"use client";

import { useEffect, useRef, useState } from "react";
import { cuesBetween, elapsedMs, type Cue, type SessionState } from "@kaos/engine";
import { isAudioArmed, playCue } from "@/lib/audio";

/** Re-render the screen at most this often; cues are still checked every frame. */
const RENDER_EVERY_MS = 100;

/**
 * The frame loop every player shares: plays due cues on every animation
 * frame, and re-renders about ten times a second. Returns the current time
 * on the player's clock, whether sound is armed, and refs the caller updates
 * when it applies a command itself.
 */
export function usePlayerLoop(opts: {
  session: SessionState;
  clock: () => number;
  cues: Cue[];
  speed?: number;
  silent?: boolean;
}) {
  const [now, setNow] = useState(() => opts.clock());
  const [soundOn, setSoundOn] = useState(false);

  const sessionRef = useRef(opts.session);
  sessionRef.current = opts.session;
  const clockRef = useRef(opts.clock);
  clockRef.current = opts.clock;
  const speedRef = useRef(opts.speed ?? 1);
  speedRef.current = opts.speed ?? 1;
  const silentRef = useRef(opts.silent ?? false);
  silentRef.current = opts.silent ?? false;
  const cuesRef = useRef(opts.cues);
  cuesRef.current = opts.cues;
  const lastElapsed = useRef<number | null>(null);
  const lastOffset = useRef(opts.session.offsetMs);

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

  return { now, setNow, soundOn, setSoundOn, sessionRef, clockRef, silentRef };
}
