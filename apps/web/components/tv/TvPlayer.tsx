"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  apply,
  compile,
  cueSchedule,
  voiceSchedule,
  liveTimeline,
  position,
  summarize,
  type Command,
  type SessionState,
  type Workout,
} from "@kaos/engine";
import { armAudio, isAudioArmed } from "@/lib/audio";
import { isVoiceEnabled, setVoiceEnabled } from "@/lib/voice";
import { Done, Live, Lobby } from "./views";
import { usePlayerLoop } from "./usePlayerLoop";

export const PREP_SEC = 10;
/** "Back" must be pressed twice within this window to end a workout. */
const END_CONFIRM_MS = 3000;

// LG Magic Remote and keyboard key codes.
/** LG remote and keyboard key codes. */
export const TV_KEYS = { ok: 13, space: 32, left: 37, up: 38, right: 39, down: 40, back: 461, backspace: 8, escape: 27, m: 77, v: 86, red: 403 };

const K = TV_KEYS;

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
  /** Back on the remote before starting, such as to a member's workout list. */
  onLobbyBack?: () => void;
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

  const [notice, setNotice] = useState<string | null>(null);
  // Read after mount: the server render can't see this TV's setting.
  const [voiceOn, setVoiceOn] = useState(true);
  useEffect(() => setVoiceOn(isVoiceEnabled()), []);
  const backPressedAt = useRef(0);

  const base = useMemo(() => compile(workout, { prepSec: PREP_SEC }), [workout]);
  const timeline = useMemo(() => liveTimeline(base, session), [base, session.extensions, session.insertedRests]);
  const cues = useMemo(() => cueSchedule(timeline), [timeline]);
  const voice = useMemo(() => voiceSchedule(timeline), [timeline]);
  const summary = useMemo(() => summarize(workout), [workout]);
  const { now, setNow, soundOn, setSoundOn, sessionRef, clockRef, silentRef } = usePlayerLoop({
    session,
    clock,
    cues,
    voice,
    speed,
    silent: props.silent,
  });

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

      // V on a keyboard, or the red button on the LG remote, at any time.
      if (code === K.v || code === K.red) {
        const on = !isVoiceEnabled();
        setVoiceEnabled(on);
        setVoiceOn(on);
        if (s.status !== "lobby") flash(on ? "Voice on" : "Voice off · beeps only");
        e.preventDefault();
        return;
      }

      if (s.status === "lobby") {
        if (code === K.ok || code === K.space) start();
        else if (props.onLobbyBack && (code === K.back || code === K.escape || code === K.backspace)) props.onLobbyBack();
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
  }, [dispatch, start, onReset, props.onLobbyBack, flash, timeline]);

  const pos = position(timeline, session, now);
  const banner = props.banner ?? (speed > 1 ? `${speed}× preview` : null);

  if (session.status === "lobby") {
    return (
      <Lobby
        workout={workout}
        summary={summary}
        banner={banner}
        onStart={start}
        startLabel={props.lobbyStartLabel}
        voiceOn={voiceOn}
      />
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
