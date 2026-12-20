"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Command, SessionState, Workout } from "@kaos/engine";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { TvPlayer } from "@/components/tv/TvPlayer";
import { TopBar } from "@/components/tv/views";
import { armAudio, isAudioArmed } from "@/lib/audio";
import { hasSupabase, supabase } from "@/lib/supabase";
import { syncServerClock } from "@/lib/serverClock";
import { errorText, sendCommand, type SessionRow } from "@/lib/db";
import { DirectHost, type AckMsg, type CommandMsg } from "@/lib/direct";

type Status =
  | { kind: "connecting" }
  | { kind: "offline"; message: string }
  | { kind: "unpaired"; code: string }
  | { kind: "paired"; roomId: string; roomName: string; displayName: string; displayId: string; playsAudio: boolean };

/** How often an unpaired TV checks whether it has been paired. */
const PAIR_POLL_MS = 3000;
/** Safety net under Realtime: re-read the session this often. */
const REFRESH_MS = 30_000;
/** Re-sync with the server clock this often; TV clocks drift. */
const CLOCK_SYNC_MS = 10 * 60_000;
/** Tell the server this TV is on (and whether its sound is armed) this often. */
const HEARTBEAT_MS = 15_000;
/** Check this often whether the TV holds newer state than the database. */
const SYNC_CHECK_MS = 2000;
/** Give the phone's own database write this long before the TV writes instead. */
const SYNC_AFTER_MS = 2500;
/** What the TV keeps in this browser, to resume at once after a reload, even offline. */
const SNAPSHOT_KEY = "kaos.tv.snapshot";

type Snapshot = {
  status: Extract<Status, { kind: "paired" }>;
  session: SessionRow;
  workout: Workout;
  clockOffsetMs: number;
};

function readSnapshot(): Snapshot | null {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    return raw ? (JSON.parse(raw) as Snapshot) : null;
  } catch {
    return null;
  }
}

/**
 * The gym TV. It signs in anonymously, shows a pairing code until an admin
 * pairs it to a room, then shows whatever workout a coach puts on that room,
 * following phone commands live. The LG remote works as a fallback controller.
 */
export default function TvPage() {
  const [status, setStatus] = useState<Status>({ kind: "connecting" });
  const [session, setSession] = useState<SessionRow | null>(null);
  const [workout, setWorkout] = useState<Workout | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  /** Only the room's sound TV rings the bells. */
  const [playsAudio, setPlaysAudio] = useState(true);
  const [channelUp, setChannelUp] = useState(true);
  const [serverUp, setServerUp] = useState(true);
  /** Phones linked to this TV directly over Wi-Fi. */
  const [phoneLinks, setPhoneLinks] = useState(0);
  const clockOffset = useRef(0);
  const clock = useRef<() => number>(() => Date.now() + clockOffset.current);
  /** The newest seq the database is known to have, per session. */
  const dbSeq = useRef<{ id: string; seq: number } | null>(null);
  const hostRef = useRef<DirectHost | null>(null);
  const sessionRef = useRef<SessionRow | null>(null);
  sessionRef.current = session;
  const versionRef = useRef<string | null>(null);

  // Cache the TV page so it opens even when the internet is down (production
  // only: in development the cache would keep serving old code).
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV !== "production") {
      // Development: remove one left by a production test, or it serves stale code.
      void navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => void r.unregister()));
      return;
    }
    navigator.serviceWorker.register("/sw.js", { scope: "/tv" }).catch(() => undefined);
  }, []);

  // Find out whether this TV is paired, or get its pairing code.
  const checkStatus = useCallback(async (): Promise<Status> => {
    const { data, error } = await supabase().rpc("display_status");
    if (error) throw error;
    if (data.paired) {
      return {
        kind: "paired",
        roomId: data.roomId,
        roomName: data.roomName,
        displayName: data.displayName,
        displayId: data.displayId,
        playsAudio: data.playsAudio !== false,
      };
    }
    return { kind: "unpaired", code: data.code };
  }, []);

  // Sign in, sync the clock, then check pairing.
  useEffect(() => {
    if (!hasSupabase()) {
      setStatus({ kind: "offline", message: "The database isn’t set up in this copy of the app." });
      return;
    }
    const db = supabase();
    let cancelled = false;
    // Pick up where this TV left off straight away (a reload mid-class), then
    // check with the server. Offline, the snapshot keeps the class running.
    const snap = readSnapshot();
    let restored = false;
    if (snap && snap.session.status !== "ended") {
      restored = true;
      clockOffset.current = snap.clockOffsetMs;
      versionRef.current = snap.session.workout_version_id;
      sessionRef.current = snap.session;
      setWorkout(snap.workout);
      setSession(snap.session);
      setStatus(snap.status);
    }
    void (async () => {
      try {
        const { data } = await db.auth.getSession();
        if (!data.session) {
          const { error } = await db.auth.signInAnonymously();
          if (error) throw error;
        } else if (!data.session.user.is_anonymous) {
          // A coach's browser is signed in as the coach; a TV needs its own sign-in.
          if (!cancelled) {
            setStatus({
              kind: "offline",
              message: "This browser is signed in as a coach. Open the TV page on the TV, or in a private window.",
            });
          }
          return;
        }
        const c = await syncServerClock(db);
        if (Number.isFinite(c.rttMs)) clockOffset.current = c.offsetMs; // offline: keep the saved offset
        const s = await checkStatus();
        if (!cancelled) setStatus(s);
      } catch (e) {
        if (cancelled) return;
        if (restored) setServerUp(false);
        else setStatus({ kind: "offline", message: `Can’t reach the server: ${errorText(e)}` });
      }
    })();
    const resync = window.setInterval(() => {
      void syncServerClock(db).then((c) => {
        if (Number.isFinite(c.rttMs)) clockOffset.current = c.offsetMs;
      });
    }, CLOCK_SYNC_MS);
    return () => {
      cancelled = true;
      window.clearInterval(resync);
    };
  }, [checkStatus]);

  // While unpaired, keep checking; a paired TV checks now and then in case it was removed.
  useEffect(() => {
    if (status.kind !== "unpaired" && status.kind !== "paired") return;
    const every = status.kind === "unpaired" ? PAIR_POLL_MS : REFRESH_MS;
    const timer = window.setInterval(() => {
      void checkStatus()
        .then((s) => setStatus((old) => (sameStatus(old, s) ? old : s)))
        .catch(() => undefined);
    }, every);
    return () => window.clearInterval(timer);
  }, [status.kind, checkStatus]);

  const roomId = status.kind === "paired" ? status.roomId : null;
  const statusPlaysAudio = status.kind === "paired" ? status.playsAudio : true;

  // Report in: the coach's phone shows whether the TV is on and its sound armed,
  // and the answer says whether this TV is the room's sound TV.
  useEffect(() => {
    setPlaysAudio(statusPlaysAudio);
    if (!roomId) return;
    let stopped = false;
    const beat = async () => {
      try {
        const { data, error } = await supabase().rpc("display_heartbeat", { p_audio_armed: isAudioArmed() });
        if (error) throw error;
        if (stopped) return;
        setServerUp(true);
        if (data?.paired) setPlaysAudio(data.playsAudio !== false);
      } catch {
        if (!stopped) setServerUp(false);
      }
    };
    void beat();
    const timer = window.setInterval(() => void beat(), HEARTBEAT_MS);
    // Pressing OK arms the sound: tell the phone straight away.
    let soon: number | undefined;
    const onKey = () => {
      window.clearTimeout(soon);
      soon = window.setTimeout(() => void beat(), 400);
    };
    window.addEventListener("keydown", onKey);
    const online = () => void beat();
    const offline = () => setServerUp(false);
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.clearTimeout(soon);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
    };
  }, [roomId, statusPlaysAudio]);

  const noteDb = useCallback((row: SessionRow) => {
    const known = dbSeq.current;
    if (!known || known.id !== row.id || row.seq > known.seq) dbSeq.current = { id: row.id, seq: row.seq };
  }, []);

  const showSession = useCallback(async (row: SessionRow) => {
    const current = sessionRef.current;
    if (row.status === "ended") {
      // Show the finish screen of the session we were on; ignore others ending.
      if (current && current.id === row.id && row.seq >= current.seq) setSession(row);
      return;
    }
    if (current && current.id === row.id && current.seq > row.seq) return; // older news
    sessionRef.current = row;
    setSession(row);
    if (versionRef.current !== row.workout_version_id) {
      versionRef.current = row.workout_version_id;
      const { data } = await supabase().from("workout_versions").select("data").eq("id", row.workout_version_id).single();
      if (versionRef.current === row.workout_version_id && data) setWorkout(data.data as Workout);
    }
  }, []);

  const loadRoomSession = useCallback(async () => {
    if (!roomId) return;
    const db = supabase();
    const { data, error } = await db
      .from("sessions")
      .select("*")
      .eq("room_id", roomId)
      .neq("status", "ended")
      .order("created_at", { ascending: false })
      .limit(1);
    if (error) return; // offline: keep running what we have
    const row = (data?.[0] as SessionRow | undefined) ?? null;
    if (row) {
      noteDb(row);
      await showSession(row);
      return;
    }
    const current = sessionRef.current;
    if (current && current.status !== "ended") {
      // It ended while we weren't listening.
      const { data: old, error: oldError } = await db.from("sessions").select("*").eq("id", current.id).maybeSingle();
      if (oldError) return;
      if (old) {
        noteDb(old as SessionRow);
        await showSession(old as SessionRow);
      } else setSession(null);
    }
  }, [roomId, showSession, noteDb]);

  // Follow the room's session live.
  const followedRoom = useRef<string | null>(null);
  useEffect(() => {
    if (!roomId) {
      // Clear only when the TV really left a room (unpaired), not on the first
      // render, before a restored snapshot has set the room.
      if (followedRoom.current) {
        setSession(null);
        setWorkout(null);
        versionRef.current = null;
      }
      followedRoom.current = null;
      return;
    }
    followedRoom.current = roomId;
    const db = supabase();
    let channel: RealtimeChannel | null = null;
    let stopped = false;
    void (async () => {
      await db.realtime.setAuth();
      if (stopped) return;
      channel = db
        .channel(`tv-${roomId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "sessions", filter: `room_id=eq.${roomId}` }, (p) => {
          noteDb(p.new as SessionRow);
          void showSession(p.new as SessionRow);
        })
        .subscribe((s) => {
          // Catch up on anything missed while connecting or after a dropout.
          if (s === "SUBSCRIBED") {
            setChannelUp(true);
            void loadRoomSession();
          } else if (s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") {
            setChannelUp(false);
          }
        });
    })();
    const timer = window.setInterval(() => void loadRoomSession(), REFRESH_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      if (channel) void db.removeChannel(channel);
    };
  }, [roomId, showSession, loadRoomSession, noteDb]);

  // The remote's commands: show them at once, then store them. If a phone got
  // there first, the database returns the latest session and we show that.
  const commit = useCallback(
    (command: Command, next: SessionState) => {
      const current = sessionRef.current;
      if (!current || !workout) return;
      const optimistic: SessionRow = { ...current, state: next, seq: next.seq, status: next.status };
      sessionRef.current = optimistic;
      setSession(optimistic);
      void sendCommand(supabase(), current, workout, command, clock.current(), next)
        .then((r) => {
          if (r.session) noteDb(r.session);
          if (r.ok) return;
          // Rejected: put back the database's version, even if it is "older" than our guess.
          if (r.session) {
            sessionRef.current = null;
            void showSession(r.session);
          }
        })
        .catch(() => void loadRoomSession());
    },
    [workout, showSession, loadRoomSession, noteDb],
  );

  // Offline, this TV is where the class lives. Once the database answers again,
  // write back anything newer; if the database is newer, show that instead.
  useEffect(() => {
    if (!roomId) return;
    let aheadSince: number | null = null;
    let busy = false;
    const timer = window.setInterval(async () => {
      const cur = sessionRef.current;
      const known = dbSeq.current;
      if (!cur || !known || known.id !== cur.id || cur.seq <= known.seq) {
        aheadSince = null;
        return;
      }
      aheadSince ??= Date.now();
      if (busy || Date.now() - aheadSince < SYNC_AFTER_MS) return;
      busy = true;
      try {
        const { data, error } = await supabase().rpc("session_sync", { p_session_id: cur.id, p_state: cur.state });
        if (error) return; // still offline
        const row = (data as { session?: SessionRow }).session;
        if (row) {
          noteDb(row);
          if (!(data as { ok: boolean }).ok) void showSession(row);
        }
        aheadSince = null;
      } finally {
        busy = false;
      }
    }, SYNC_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [roomId, noteDb, showSession]);

  // Phones on the gym Wi-Fi can link straight to this TV.
  const displayId = status.kind === "paired" ? status.displayId : null;
  useEffect(() => {
    setPhoneLinks(0);
    if (!roomId || !displayId) return;
    const host = new DirectHost(supabase(), roomId, displayId, {
      command: (msg: CommandMsg): Omit<AckMsg, "t" | "id"> => {
        const cur = sessionRef.current;
        if (!cur || cur.id !== msg.sessionId) return { ok: false, reason: "other-session", session: cur };
        if (cur.seq !== msg.expectedSeq) return { ok: false, reason: "stale", session: cur };
        if (!msg.state || msg.state.seq !== msg.expectedSeq + 1) return { ok: false, reason: "invalid", session: cur };
        const next: SessionRow = { ...cur, state: msg.state, seq: msg.state.seq, status: msg.state.status };
        sessionRef.current = next;
        setSession(next);
        return { ok: true, session: next };
      },
      change: setPhoneLinks,
    });
    hostRef.current = host;
    void host.start();
    return () => {
      host.stop();
      if (hostRef.current === host) hostRef.current = null;
    };
  }, [roomId, displayId]);

  // Tell linked phones about every change, wherever it came from; and keep a
  // snapshot so a reload resumes at once.
  useEffect(() => {
    if (!session) return;
    hostRef.current?.broadcast(session);
    if (status.kind === "paired" && workout && versionRef.current === session.workout_version_id) {
      try {
        const snap: Snapshot = { status, session, workout, clockOffsetMs: clockOffset.current };
        localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snap));
      } catch {
        // storage full or blocked: reloads just take a moment longer
      }
    }
  }, [session, workout, status]);

  const ready = status.kind === "paired" && session !== null && workout !== null;

  // On the waiting screens OK turns the sound on, so the first bell isn't missed.
  useEffect(() => {
    if (ready) return; // TvPlayer handles keys
    const onKey = (e: KeyboardEvent) => {
      if (e.keyCode === 13 || e.keyCode === 32) {
        setSoundOn(armAudio());
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    const t = window.setInterval(() => setSoundOn(isAudioArmed()), 1000);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearInterval(t);
    };
  }, [ready]);

  const now = useCallback(() => clock.current(), []);
  const connectionLost = status.kind === "paired" && !(channelUp && serverUp);
  const lostText =
    phoneLinks > 0 ? "⚠ No internet · coach’s phone connected over Wi-Fi" : "⚠ Connection lost · still running";

  if (ready) {
    return (
      <TvPlayer
        key={session.id}
        workout={workout}
        session={session.state}
        clock={now}
        commit={commit}
        silent={!playsAudio}
        banner={connectionLost ? lostText : null}
        lobbyStartLabel="Press OK to start, or start from the coach’s phone"
      />
    );
  }

  return (
    <div className="tv tv-lobby">
      <TopBar
        left={<span className="brand">KAOSMT</span>}
        right={status.kind === "paired" ? `${status.roomName} · ${status.displayName}` : null}
      />
      <div className="done-body">
        {status.kind === "connecting" && <div className="done-meta">Connecting…</div>}
        {status.kind === "offline" && (
          <>
            <div className="wait-title">Not connected</div>
            <div className="done-meta">{status.message}</div>
            <a className="start-btn" href="/tv/local">
              Use this TV offline
            </a>
          </>
        )}
        {status.kind === "unpaired" && (
          <>
            <div className="done-meta">Pair this TV on the coach page with this code</div>
            <div className="pair-code">
              {status.code.slice(0, 3)} {status.code.slice(3)}
            </div>
            <div className="done-meta">The code changes every 15 minutes.</div>
          </>
        )}
        {status.kind === "paired" && (
          <>
            <div className="wait-title">{status.roomName}</div>
            <div className="done-meta">Waiting for a workout from the coach</div>
            {playsAudio ? (
              <div className={soundOn ? "sound-state on" : "sound-state"}>
                {soundOn ? "Sound on" : "Press OK to turn on sound"}
              </div>
            ) : (
              <div className="sound-state on">Another TV in this room plays the sound</div>
            )}
            {connectionLost && <div className="sound-state">⚠ Connection lost · reconnecting</div>}
          </>
        )}
      </div>
    </div>
  );
}

function sameStatus(a: Status, b: Status): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "unpaired" && b.kind === "unpaired") return a.code === b.code;
  if (a.kind === "paired" && b.kind === "paired") {
    return (
      a.roomId === b.roomId &&
      a.roomName === b.roomName &&
      a.displayName === b.displayName &&
      a.displayId === b.displayId &&
      a.playsAudio === b.playsAudio
    );
  }
  return true;
}
