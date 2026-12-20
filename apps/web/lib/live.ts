"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { apply, compile, type Command, type Workout } from "@kaos/engine";
import { PREP_SEC } from "@/components/tv/TvPlayer";
import { sendCommand, type DisplayRow, type SessionRow } from "./db";
import { DirectClient, type AckMsg } from "./direct";

export { TV_SILENT_AFTER_MS, summarizeTvs, type TvSummary } from "./tvStatus";

/** How the phone is connected to the room right now. */
export type Link = "connecting" | "live" | "reconnecting" | "offline";

/** How long to wait for the database once a TV has confirmed over Wi-Fi. */
const WIFI_GRACE_MS = 1500;
/** Safety net under Realtime: re-read this often. */
const REFRESH_MS = 20_000;

export type SendResult = { ok: true; via: "internet" | "wifi" } | { ok: false; message: string };

/**
 * Follows the open session of one room: loads it and its workout, listens for
 * changes, and sends commands. Commands show at once (the engine works out
 * the new state here) and are then stored; if another coach got there first,
 * the latest session from the database replaces the guess.
 */
export function useRoomSession(
  db: SupabaseClient | null,
  roomId: string | null,
  clock: () => number,
  /** The room's TVs, to open a direct Wi-Fi link to each. */
  displayIds: string[] = [],
) {
  const [session, setSession] = useState<SessionRow | null>(null);
  const [workout, setWorkout] = useState<Workout | null>(null);
  const [link, setLink] = useState<Link>("connecting");
  /** How many TVs the phone has a direct Wi-Fi link to. */
  const [direct, setDirect] = useState(0);
  const directRef = useRef<DirectClient | null>(null);
  const sessionRef = useRef<SessionRow | null>(null);
  const versionRef = useRef<string | null>(null);
  const workoutRef = useRef<Workout | null>(null);
  const clockRef = useRef(clock);
  clockRef.current = clock;

  const show = useCallback(
    async (row: SessionRow | null, force = false) => {
      const current = sessionRef.current;
      if (row && !force && current && current.id === row.id && current.seq > row.seq) return; // older news
      sessionRef.current = row;
      setSession(row);
      if (!row || !db) return;
      if (versionRef.current !== row.workout_version_id) {
        versionRef.current = row.workout_version_id;
        const { data } = await db.from("workout_versions").select("data").eq("id", row.workout_version_id).single();
        if (versionRef.current === row.workout_version_id && data) {
          workoutRef.current = data.data as Workout;
          setWorkout(data.data as Workout);
        }
      }
    },
    [db],
  );

  const refresh = useCallback(async () => {
    if (!db || !roomId) return;
    const { data, error } = await db
      .from("sessions")
      .select("*")
      .eq("room_id", roomId)
      .neq("status", "ended")
      .order("created_at", { ascending: false })
      .limit(1);
    if (error) return;
    const row = (data?.[0] as SessionRow | undefined) ?? null;
    const current = sessionRef.current;
    if (!row && current && current.status !== "ended") {
      // It ended (or was replaced) while we weren't listening.
      const { data: old, error: oldError } = await db.from("sessions").select("*").eq("id", current.id).maybeSingle();
      if (oldError) return; // offline: keep what we have
      await show((old as SessionRow | null) ?? null, true);
      return;
    }
    if (row || !current) await show(row);
  }, [db, roomId, show]);

  useEffect(() => {
    sessionRef.current = null;
    versionRef.current = null;
    setSession(null);
    setWorkout(null);
    if (!db || !roomId) return;
    let channel: RealtimeChannel | null = null;
    let stopped = false;
    setLink("connecting");
    void (async () => {
      await db.realtime.setAuth();
      if (stopped) return;
      channel = db
        .channel(`room-${roomId}-${Math.random().toString(36).slice(2, 8)}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "sessions", filter: `room_id=eq.${roomId}` }, (p) => {
          const row = p.new as SessionRow;
          if (!row?.id) return;
          const current = sessionRef.current;
          // Another room session starting replaces ours; ours ending shows the finish.
          if (row.status === "ended" && current && current.id !== row.id) return;
          void show(row);
        })
        .subscribe((s) => {
          if (s === "SUBSCRIBED") {
            setLink("live");
            void refresh();
          } else if (s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") {
            setLink(navigator.onLine ? "reconnecting" : "offline");
          }
        });
    })();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    const offline = () => setLink("offline");
    const online = () => {
      setLink("reconnecting");
      void refresh();
    };
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
      if (channel) void db.removeChannel(channel);
    };
  }, [db, roomId, refresh, show]);

  // The direct Wi-Fi link to the room's TVs, opened while the internet is up.
  useEffect(() => {
    setDirect(0);
    if (!db || !roomId) return;
    const client = new DirectClient(db, roomId, {
      state: (row) => {
        // Only the session this phone follows, and only newer news.
        const current = sessionRef.current;
        if (current && current.id !== row.id && row.status === "ended") return;
        void show(row);
      },
      change: setDirect,
    });
    directRef.current = client;
    void client.start();
    return () => {
      client.stop();
      if (directRef.current === client) directRef.current = null;
    };
  }, [db, roomId, show]);

  const targets = displayIds.join(",");
  useEffect(() => {
    directRef.current?.setTargets(targets ? targets.split(",") : []);
  }, [targets, roomId]);

  const send = useCallback(
    async (command: Command): Promise<SendResult> => {
      const current = sessionRef.current;
      const w = workoutRef.current;
      if (!db || !current || !w) return { ok: false, message: "Nothing is loaded on this room yet." };
      const now = clockRef.current();
      const result = apply(compile(w, { prepSec: PREP_SEC }), current.state, command, now);
      if (!result.ok) return { ok: false, message: "That doesn’t apply right now." };
      sessionRef.current = { ...current, state: result.state, seq: result.state.seq, status: result.state.status };
      setSession(sessionRef.current);
      // Both paths at once: over Wi-Fi straight to the TVs, and through the database.
      const viaWifi =
        directRef.current?.command({ sessionId: current.id, type: command.type, expectedSeq: current.seq, state: result.state }) ??
        Promise.resolve(null);
      const viaDb = sendCommand(db, current, w, command, now, result.state).then(
        (r) => ({ kind: "db" as const, r }),
        () => ({ kind: "db-failed" as const }),
      );
      // A dropped internet connection can take a long time to fail. If a TV has
      // taken the command over Wi-Fi and the database still hasn't answered, go on.
      const wifiFirst = viaWifi.then((ack) =>
        ack?.ok
          ? new Promise<{ kind: "wifi"; ack: AckMsg }>((resolve) => window.setTimeout(() => resolve({ kind: "wifi", ack }), WIFI_GRACE_MS))
          : new Promise<never>(() => undefined),
      );
      const first = await Promise.race([viaDb, wifiFirst]);

      if (first.kind === "wifi") {
        void viaDb.then((d) => {
          if (d.kind === "db" && d.r.session) void show(d.r.session);
        });
        if (first.ack.session) await show(first.ack.session, true);
        return { ok: true, via: "wifi" };
      }
      if (first.kind === "db") {
        const r = first.r;
        if (r.ok) {
          await show(r.session);
          return { ok: true, via: "internet" };
        }
        if (r.session) await show(r.session, true);
        else await refresh();
        return {
          ok: false,
          message: r.reason === "stale" ? "Someone else changed it first. Showing the latest." : "The TV has moved on. Showing the latest.",
        };
      }
      // No internet: the TV's answer over Wi-Fi decides.
      const ack = await viaWifi;
      if (ack?.ok) {
        if (ack.session) await show(ack.session, true);
        return { ok: true, via: "wifi" };
      }
      if (ack?.session) {
        await show(ack.session, true);
        return { ok: false, message: "The TV has moved on. Showing the latest." };
      }
      await show(current, true);
      return { ok: false, message: "Couldn’t reach the TV or the server. Try again." };
    },
    [db, show, refresh],
  );

  /** Puts a published workout version on the room, ending whatever was there. */
  const load = useCallback(
    async (versionId: string) => {
      if (!db || !roomId) return;
      const { data, error } = await db.rpc("load_session", { p_room_id: roomId, p_version_id: versionId });
      if (error) throw error;
      await show(data as SessionRow, true);
    },
    [db, roomId, show],
  );

  return { session, workout, link, direct, send, load, refresh };
}

/** The TVs in a room, kept live, for the remote's status line. */
export function useRoomDisplays(db: SupabaseClient | null, roomId: string | null): DisplayRow[] {
  const [displays, setDisplays] = useState<DisplayRow[]>([]);
  useEffect(() => {
    setDisplays([]);
    if (!db || !roomId) return;
    let stopped = false;
    const load = async () => {
      const { data } = await db.from("displays").select("*").eq("room_id", roomId).order("paired_at");
      if (!stopped && data) setDisplays(data as DisplayRow[]);
    };
    void load();
    const channel = db
      .channel(`displays-${roomId}-${Math.random().toString(36).slice(2, 8)}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "displays", filter: `room_id=eq.${roomId}` }, () => void load())
      .subscribe();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      void db.removeChannel(channel);
    };
  }, [db, roomId]);
  return displays;
}

/** Keeps the phone's screen on while a class runs. */
export function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on) return;
    type Sentinel = { release: () => Promise<void> };
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<Sentinel> } };
    let lock: Sentinel | null = null;
    const take = () => {
      if (document.visibilityState !== "visible") return;
      nav.wakeLock
        ?.request("screen")
        .then((l) => (lock = l))
        .catch(() => undefined);
    };
    take();
    document.addEventListener("visibilitychange", take);
    return () => {
      document.removeEventListener("visibilitychange", take);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}
