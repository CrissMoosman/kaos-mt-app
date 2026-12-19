"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  apply,
  compile,
  cueSchedule,
  cuesBetween,
  liveTimeline,
  elapsedMs,
  position,
  summarize,
  type Command,
  type SessionState,
  type Workout,
} from "@kaos/engine";
import { armAudio, isAudioArmed, playCue } from "@/lib/audio";
import { Done, Live, Lobby } from "./views";

export const PREP_SEC = 10;
/** Re-render the screen at most this often; cues are still checked every frame. */
const RENDER_EVERY_MS = 100;
/** "Back" must be pressed twice within this window to end a workout. */
const END_CONFIRM_MS = 3000;

// LG Magic Remote and keyboard key codes.
const K = { ok: 13, space: 32, left: 37, up: 38, right: 39, down: 40, back: 461, backspace: 8, escape: 27, m: 77 };

export type TvPlayerProps = {
  workout: Workout;
  session: SessionState;
  /** Current time in ms on the shared clock (server time for synced TVs). */
  clock: () => number;
  /** Preview speed, 1 for real time. Only widens the cue window. */
  speed?: number;
  banner?: string | null;
  /**
   * Called with a command the remote or keyboard produced, and the state the
   * engine computed for it. The parent stores it (locally or in Supabase).
   */
  commit: (command: Command, next: SessionState) => void;
  /** Back to the lobby after the finish. Omitted when a coach decides what's next. */
  onReset?: () => void;
  /** Extra text for the top bar, such as the room name. */
  lobbyStartLabel?: string;
  /** Another TV in the room rings the bells; this one stays quiet. */
  silent?: boolean;
};

/**
 * The gym TV: lobby, live and finish screens, with cues and LG remote keys.
 * It owns no workout state of its own, so the same screen runs from local
 * storage or from a Supabase session that phones also control.
 */
export function TvPlayer(props: TvPlayerProps) {
  const { workout, session, clock, commit } = props;
  const speed = props.speed ?? 1;

  const [now, setNow] = useState(() => clock());
  const [soundOn, setSoundOn] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const sessionRef = useRef(session);
  sessionRef.current = session;
  const clockRef = useRef(clock);
  clockRef.current = clock;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const silentRef = useRef(props.silent ?? false);
  silentRef.current = props.silent ?? false;
  const lastElapsed = useRef<number | null>(null);
  const lastOffset = useRef(session.offsetMs);
  const backPressedAt = useRef(0);

  const base = useMemo(() => compile(workout, { prepSec: PREP_SEC }), [workout]);
  const timeline = useMemo(() => liveTimeline(base, session), [base, session.extensions, session.insertedRests]);
  const cues = useMemo(() => cueSchedule(timeline), [timeline]);
  const summary = useMemo(() => summarize(workout), [workout]);
  const cuesRef = useRef(cues);
  cuesRef.current = cues;

  // Frame loop: play due cues every frame, re-render ~10 times a second.
  useEffect(() => {
    let raf = 0;
    let lastRender = 0;
    const frame = () => {
      const t = clockRef.current();
      const s = sessionRef.current;
      if (s.status === "running") {
        const e = elapsedMs(s, t);
        // A skip (here or from a phone) moves the offset: play the new segment's start cue once.
        if (s.offsetMs !== lastOffset.current) {
          lastOffset.current = s.offsetMs;
          lastElapsed.current = e - 1;
        }
        const last = lastElapsed.current;
        // A large gap means a reload or a stall: don't replay old cues.
        if (last !== null && e > last && e - last < 1500 * speedRef.current) {
          if (!s.muted && !silentRef.current) for (const cue of cuesBetween(cuesRef.current, last, e)) playCue(cue.kind);
        }
        lastElapsed.current = e;
      } else {
        lastOffset.current = s.offsetMs;
        lastElapsed.current = s.startedAt === null ? null : elapsedMs(s, t);
      }
      const real = performance.now();
      if (real - lastRender >= RENDER_EVERY_MS) {
        lastRender = real;
        setNow(t);
        setSoundOn(isAudioArmed());
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Keep the screen awake while a workout runs, whoever started it.
  useEffect(() => {
    if (session.status === "running") void requestWakeLock();
  }, [session.status]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && sessionRef.current.status === "running") void requestWakeLock();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  const flash = useCallback((text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice((n) => (n === text ? null : n)), END_CONFIRM_MS);
  }, []);

  const dispatch = useCallback(
    (command: Command) => {
      const t = clockRef.current();
      const result = apply(base, sessionRef.current, command, t);
      if (!result.ok) return;
      sessionRef.current = result.state;
      commit(command, result.state);
      setNow(t);
    },
    [base, commit],
  );

  const start = useCallback(() => {
    setSoundOn(armAudio());
    dispatch({ type: "start" });
  }, [dispatch]);

  const onReset = props.onReset;

  // Remote control and keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const code = e.keyCode;
      const s = sessionRef.current;
      const finished = s.status === "ended" || (s.status !== "lobby" && position(timeline, s, clockRef.current()).done);
      let handled = true;

      if (s.status === "lobby") {
        if (code === K.ok || code === K.space) start();
        else handled = false;
      } else if (finished) {
        if (onReset && (code === K.ok || code === K.space || code === K.back || code === K.escape)) onReset();
        else if (code === K.ok || code === K.space) {
          setSoundOn(armAudio());
        } else handled = false;
      } else if (code === K.ok || code === K.space) {
        if (!isAudioArmed() && !silentRef.current) {
          setSoundOn(armAudio());
          flash("Sound on");
        } else {
          dispatch({ type: s.status === "paused" ? "resume" : "pause" });
        }
      } else if (code === K.right) dispatch({ type: "next" });
      else if (code === K.left) dispatch({ type: "previous" });
      else if (code === K.up) {
        dispatch({ type: "extend", sec: 30 });
        flash("+30 seconds");
      } else if (code === K.down) {
        dispatch({ type: "restartBlock" });
        flash("Block restarted");
      } else if (code === K.m) {
        dispatch({ type: "mute" });
      } else if (code === K.back || code === K.backspace || code === K.escape) {
        if (Date.now() - backPressedAt.current < END_CONFIRM_MS) dispatch({ type: "end" });
        else {
          backPressedAt.current = Date.now();
          flash("Press Back again to end the workout");
        }
      } else handled = false;

      if (handled) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dispatch, start, onReset, flash, timeline]);

  const pos = position(timeline, session, now);
  const banner = props.banner ?? (speed > 1 ? `${speed}× preview` : null);

  if (session.status === "lobby") {
    return (
      <Lobby workout={workout} summary={summary} banner={banner} onStart={start} startLabel={props.lobbyStartLabel} />
    );
  }
  if (session.status === "ended" || pos.done || !pos.segment) {
    return <Done workout={workout} summary={summary} ended={session.status === "ended"} onReset={onReset} banner={banner} />;
  }

  return (
    <Live
      workout={workout}
      timeline={timeline}
      pos={pos}
      segment={pos.segment}
      paused={session.status === "paused"}
      muted={session.muted && !props.silent}
      soundOn={soundOn || !!props.silent}
      notice={notice}
      banner={banner}
    />
  );
}

async function requestWakeLock() {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<unknown> } };
    await nav.wakeLock?.request("screen");
  } catch {
    // Not supported or refused; turn off the TV's own screen saver instead.
  }
}
