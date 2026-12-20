"use client";

import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type { SessionState } from "@kaos/engine";
import type { SessionRow } from "./db";

/**
 * The direct link: a WebRTC data channel between the coach's phone and each
 * TV in the room, over the gym Wi-Fi. It is set up while the internet is up,
 * by swapping an offer and an answer on the room's private Realtime channel
 * ("direct:<room id>", which only the room's coaches and TVs can use). Once
 * open it needs no internet: phone and TV talk across the local network.
 *
 * No STUN or TURN servers: only local-network addresses are offered, so the
 * link works on the gym Wi-Fi and nowhere else. A Wi-Fi network that keeps
 * devices apart (most guest networks) blocks it; the internet path still works.
 */

export type CommandMsg = {
  t: "cmd";
  id: string;
  sessionId: string;
  type: string;
  expectedSeq: number;
  /** The state the phone's engine computed; the TV takes it if nothing changed since. */
  state: SessionState;
};
export type AckMsg = { t: "ack"; id: string; ok: boolean; reason?: string; session?: SessionRow | null };
export type StateMsg = { t: "state"; session: SessionRow };
type PingMsg = { t: "ping" } | { t: "pong" };
type Msg = CommandMsg | AckMsg | StateMsg | PingMsg;

type Signal = {
  kind: "offer" | "answer";
  /** Phone link id, or the TV's display id. */
  from: string;
  to: string;
  sdp: RTCSessionDescriptionInit;
};

const RTC_CONFIG: RTCConfiguration = { iceServers: [] };
const ICE_WAIT_MS = 2500;
const ANSWER_WAIT_MS = 8000;
const OPEN_WAIT_MS = 8000;
const PING_MS = 4000;
/** No message for this long and the link counts as dead. */
const DEAD_AFTER_MS = 12_000;
const RETRY_MS = 8000;
const ACK_WAIT_MS = 2500;

const randomId = () => Math.random().toString(36).slice(2, 10);

export function directLinkSupported(): boolean {
  return typeof window !== "undefined" && typeof window.RTCPeerConnection === "function";
}

/** Waits until the browser has listed its local addresses (no trickle ICE: one offer, one answer). */
function iceGathered(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      if (pc.iceGatheringState === "complete") {
        pc.removeEventListener("icegatheringstatechange", done);
        resolve();
      }
    };
    pc.addEventListener("icegatheringstatechange", done);
    setTimeout(resolve, ICE_WAIT_MS);
  });
}

/** The room's private set-up channel. */
async function openSignals(db: SupabaseClient, roomId: string, onSignal: (s: Signal) => void, onUp?: () => void) {
  await db.realtime.setAuth();
  const channel: RealtimeChannel = db.channel(`direct:${roomId}`, { config: { private: true, broadcast: { self: false } } });
  let up = false;
  channel.on("broadcast", { event: "signal" }, (m) => onSignal(m.payload as Signal));
  channel.subscribe((s) => {
    up = s === "SUBSCRIBED";
    if (up) onUp?.();
  });
  return {
    get up() {
      return up;
    },
    send: (s: Signal) => channel.send({ type: "broadcast", event: "signal", payload: s }),
    close: () => void db.removeChannel(channel),
  };
}

type Peer = {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  lastHeard: number;
  ping?: number;
};

function closePeer(p: Peer) {
  window.clearInterval(p.ping);
  try {
    p.dc?.close();
    p.pc.close();
  } catch {
    // already closed
  }
}

function send(p: Peer, msg: Msg): boolean {
  if (p.dc?.readyState !== "open") return false;
  try {
    p.dc.send(JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------------- */
/* Phone side                                                                */
/* ------------------------------------------------------------------------- */

/**
 * The phone opens a link to every TV in the room and keeps it open, retrying
 * while the internet is up. Commands go to all open TVs; state comes back
 * from whichever TV changed.
 */
export class DirectClient {
  private peers = new Map<string, Peer>();
  private connecting = new Set<string>();
  private targets: string[] = [];
  private waiting = new Map<string, (s: Signal) => void>();
  private acks = new Map<string, (a: AckMsg) => void>();
  private signals: Awaited<ReturnType<typeof openSignals>> | null = null;
  private timer = 0;
  private stopped = false;

  constructor(
    private db: SupabaseClient,
    private roomId: string,
    private on: { state: (row: SessionRow) => void; change: (openCount: number) => void },
  ) {}

  async start() {
    if (!directLinkSupported()) return;
    this.signals = await openSignals(
      this.db,
      this.roomId,
      (s) => {
        if (s.kind === "answer") this.waiting.get(s.to)?.(s);
      },
      // Link up as soon as the set-up channel is ready (and again after it reconnects).
      () => window.setTimeout(() => this.tick(), 300),
    );
    if (this.stopped) return this.signals.close();
    this.timer = window.setInterval(() => this.tick(), RETRY_MS);
  }

  stop() {
    this.stopped = true;
    window.clearInterval(this.timer);
    for (const p of this.peers.values()) closePeer(p);
    this.peers.clear();
    this.signals?.close();
  }

  /** The TVs to link to (display ids). */
  setTargets(ids: string[]) {
    this.targets = ids;
    for (const [id, p] of this.peers) {
      if (!ids.includes(id)) {
        closePeer(p);
        this.peers.delete(id);
      }
    }
    this.report();
    this.tick();
  }

  get openCount(): number {
    let n = 0;
    for (const p of this.peers.values()) if (p.dc?.readyState === "open") n++;
    return n;
  }

  /** Sends a command to every linked TV. Resolves with the first answer, or null if none came. */
  command(msg: Omit<CommandMsg, "t" | "id">): Promise<AckMsg | null> {
    const id = randomId();
    let sent = 0;
    for (const p of this.peers.values()) if (send(p, { t: "cmd", id, ...msg })) sent++;
    if (sent === 0) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.acks.delete(id);
        resolve(null);
      }, ACK_WAIT_MS);
      this.acks.set(id, (a) => {
        window.clearTimeout(timer);
        this.acks.delete(id);
        resolve(a);
      });
    });
  }

  private report() {
    this.on.change(this.openCount);
  }

  private tick() {
    if (this.stopped || !this.signals?.up) return;
    for (const id of this.targets) {
      const p = this.peers.get(id);
      const alive = p && p.dc?.readyState === "open" && Date.now() - p.lastHeard < DEAD_AFTER_MS;
      if (alive || this.connecting.has(id)) continue;
      if (p) {
        closePeer(p);
        this.peers.delete(id);
        this.report();
      }
      void this.connect(id);
    }
  }

  private async connect(displayId: string) {
    this.connecting.add(displayId);
    const linkId = randomId();
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const peer: Peer = { pc, dc: null, lastHeard: Date.now() };
    try {
      const dc = pc.createDataChannel("kaos", { ordered: true });
      peer.dc = dc;
      dc.onmessage = (e) => {
        peer.lastHeard = Date.now();
        const msg = JSON.parse(String(e.data)) as Msg;
        if (msg.t === "state") this.on.state(msg.session);
        else if (msg.t === "ack") {
          this.acks.get(msg.id)?.(msg);
          if (msg.session) this.on.state(msg.session);
        }
      };
      dc.onclose = () => this.report();

      await pc.setLocalDescription(await pc.createOffer());
      await iceGathered(pc);
      const answer = new Promise<Signal | null>((resolve) => {
        this.waiting.set(linkId, resolve);
        window.setTimeout(() => resolve(null), ANSWER_WAIT_MS);
      });
      await this.signals!.send({ kind: "offer", from: linkId, to: displayId, sdp: pc.localDescription!.toJSON() });
      const a = await answer;
      if (!a || this.stopped) throw new Error("No answer from the TV");
      await pc.setRemoteDescription(a.sdp);
      await new Promise<void>((resolve, reject) => {
        if (dc.readyState === "open") return resolve();
        const t = window.setTimeout(() => reject(new Error("Link didn’t open")), OPEN_WAIT_MS);
        dc.onopen = () => {
          window.clearTimeout(t);
          resolve();
        };
      });
      peer.lastHeard = Date.now();
      peer.ping = window.setInterval(() => send(peer, { t: "ping" }), PING_MS);
      this.peers.get(displayId) && closePeer(this.peers.get(displayId)!);
      this.peers.set(displayId, peer);
      this.report();
    } catch {
      closePeer(peer);
    } finally {
      this.waiting.delete(linkId);
      this.connecting.delete(displayId);
    }
  }
}

/* ------------------------------------------------------------------------- */
/* TV side                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * The TV answers phones' offers addressed to it, then takes commands over the
 * link and sends its state back to every linked phone whenever it changes.
 */
export class DirectHost {
  private peers = new Map<string, Peer>();
  private signals: Awaited<ReturnType<typeof openSignals>> | null = null;
  private sweep = 0;
  private stopped = false;

  constructor(
    private db: SupabaseClient,
    private roomId: string,
    private displayId: string,
    private on: { command: (msg: CommandMsg) => Omit<AckMsg, "t" | "id">; change: (openCount: number) => void },
  ) {}

  async start() {
    if (!directLinkSupported()) return;
    this.signals = await openSignals(this.db, this.roomId, (s) => {
      if (s.kind === "offer" && s.to === this.displayId) void this.answer(s);
    });
    if (this.stopped) return this.signals.close();
    // Drop phones that went quiet.
    this.sweep = window.setInterval(() => {
      for (const [id, p] of this.peers) {
        if (Date.now() - p.lastHeard > DEAD_AFTER_MS || p.pc.connectionState === "failed" || p.pc.connectionState === "closed") {
          closePeer(p);
          this.peers.delete(id);
          this.report();
        }
      }
    }, PING_MS);
  }

  stop() {
    this.stopped = true;
    window.clearInterval(this.sweep);
    for (const p of this.peers.values()) closePeer(p);
    this.peers.clear();
    this.signals?.close();
  }

  get openCount(): number {
    let n = 0;
    for (const p of this.peers.values()) if (p.dc?.readyState === "open") n++;
    return n;
  }

  broadcast(session: SessionRow) {
    for (const p of this.peers.values()) send(p, { t: "state", session });
  }

  private report() {
    this.on.change(this.openCount);
  }

  private async answer(offer: Signal) {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const peer: Peer = { pc, dc: null, lastHeard: Date.now() };
    this.peers.get(offer.from) && closePeer(this.peers.get(offer.from)!);
    this.peers.set(offer.from, peer);
    pc.ondatachannel = (e) => {
      const dc = e.channel;
      peer.dc = dc;
      dc.onopen = () => this.report();
      dc.onclose = () => this.report();
      dc.onmessage = (ev) => {
        peer.lastHeard = Date.now();
        const msg = JSON.parse(String(ev.data)) as Msg;
        if (msg.t === "ping") send(peer, { t: "pong" });
        else if (msg.t === "cmd") send(peer, { t: "ack", id: msg.id, ...this.on.command(msg) });
      };
    };
    try {
      await pc.setRemoteDescription(offer.sdp);
      await pc.setLocalDescription(await pc.createAnswer());
      await iceGathered(pc);
      await this.signals!.send({ kind: "answer", from: this.displayId, to: offer.from, sdp: pc.localDescription!.toJSON() });
    } catch {
      closePeer(peer);
      this.peers.delete(offer.from);
    }
  }
}
