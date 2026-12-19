"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { newSession, type SessionState, type Workout } from "@kaos/engine";
import { TvPlayer } from "@/components/tv/TvPlayer";
import { clearSession, loadSession, loadWorkout, saveSession } from "@/lib/storage";

/**
 * The TV without a network: runs the workout saved in this browser. Useful for
 * trying a workout, for `?speed=10` previews, and if the gym's internet is down.
 */
export default function LocalTvPage() {
  const [workout, setWorkout] = useState<Workout | null>(null);
  const [session, setSession] = useState<SessionState>(newSession);
  const [speed, setSpeed] = useState(1);
  const clock = useRef<() => number>(() => Date.now());

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const s = Math.min(60, Math.max(1, Number(params.get("speed")) || 1));
    const origin = Date.now();
    clock.current = s === 1 ? () => Date.now() : () => origin + (Date.now() - origin) * s;
    setSpeed(s);

    const w = loadWorkout();
    setWorkout(w);
    if (s === 1) {
      const saved = loadSession(w.id);
      if (saved && saved.status !== "ended") setSession(saved);
    }
  }, []);

  const commit = useCallback(
    (_: unknown, next: SessionState) => {
      setSession(next);
      if (speed === 1 && workout) saveSession(workout.id, next);
    },
    [speed, workout],
  );

  const reset = useCallback(() => {
    setSession(newSession());
    clearSession();
  }, []);

  const now = useCallback(() => clock.current(), []);

  if (!workout) return <div className="tv" />;
  return <TvPlayer workout={workout} session={session} clock={now} speed={speed} commit={commit} onReset={reset} />;
}
