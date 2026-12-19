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

type Status =
  | { kind: "connecting" }
  | { kind: "offline"; message: string }
  | { kind: "unpaired"; code: string }
  | { kind: "paired"; roomId: string; roomName: string; displayName: string; playsAudio: boolean };

/** How often an unpaired TV checks whether it has been paired. */
const PAIR_POLL_MS = 3000;
/** Safety net under Realtime: re-read the session this often. */
const REFRESH_MS = 30_000;
/** Re-sync with the server clock this often; TV clocks drift. */
const CLOCK_SYNC_MS = 10 * 60_000;
/** Tell the server this TV is on (and whether its sound is armed) this often. */
const HEARTBEAT_MS = 15_000;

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
  const clock = useRef<() => number>(() => Date.now());
  const sessionRef = useRef<SessionRow | null>(null);
  sessionRef.current = session;
  const versionRef = useRef<string | null>(null);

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
        clock.current = (await syncServerClock(db)).now;
        const s = await checkStatus();
        if (!cancelled) setStatus(s);
      } catch (e) {
        if (!cancelled) setStatus({ kind: "offline", message: `Can’t reach the server: ${errorText(e)}` });
      }
    })();
    const resync = window.setInterval(() => {
      void syncServerClock(db).then((c) => (clock.current = c.now));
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
    const { data } = await db
      .from("sessions")
      .select("*")
      .eq("room_id", roomId)
      .neq("status", "ended")
      .order("created_at", { ascending: false })
      .limit(1);
    const row = (data?.[0] as SessionRow | undefined) ?? null;
    if (row) {
      await showSession(row);
      return;
    }
    const current = sessionRef.current;
    if (current && current.status !== "ended") {
      // It ended while we weren't listening.
      const { data: old } = await db.from("sessions").select("*").eq("id", current.id).maybeSingle();
      if (old) await showSession(old as SessionRow);
      else setSession(null);
    }
  }, [roomId, showSession]);

  // Follow the room's session live.
  useEffect(() => {
    if (!roomId) {
      setSession(null);
      setWorkout(null);
      versionRef.current = null;
      return;
    }
    const db = supabase();
    let channel: RealtimeChannel | null = null;
    let stopped = false;
    void (async () => {
      await db.realtime.setAuth();
      if (stopped) return;
      channel = db
        .channel(`tv-${roomId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "sessions", filter: `room_id=eq.${roomId}` }, (p) => {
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
  }, [roomId, showSession, loadRoomSession]);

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
          if (r.ok) return;
          // Rejected: put back the database's version, even if it is "older" than our guess.
          if (r.session) {
            sessionRef.current = null;
            void showSession(r.session);
          }
        })
        .catch(() => void loadRoomSession());
    },
    [workout, showSession, loadRoomSession],
  );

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

  if (ready) {
    return (
      <TvPlayer
        key={session.id}
        workout={workout}
        session={session.state}
        clock={now}
        commit={commit}
        silent={!playsAudio}
        banner={connectionLost ? "⚠ Connection lost · still running" : null}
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
      a.roomId === b.roomId && a.roomName === b.roomName && a.displayName === b.displayName && a.playsAudio === b.playsAudio
    );
  }
  return true;
}
