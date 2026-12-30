"use client";

import { useEffect, useRef, useState } from "react";
import { cuesBetween, elapsedMs, voiceBetween, type Cue, type SessionState, type VoiceCue } from "@kaos/engine";
import { isAudioArmed, playCue } from "@/lib/audio";
import { isVoiceEnabled, isVoiceReady, speak, voiceLeadMs } from "@/lib/voice";

/** Beeps the voice says instead, once this device has shown it can speak. */
const SPOKEN_KINDS = new Set<Cue["kind"]>(["tick", "warning"]);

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
  /** Spoken cues; spoken slightly early so they're heard on the beat. */
  voice?: VoiceCue[];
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
  const voiceRef = useRef(opts.voice ?? []);
  voiceRef.current = opts.voice ?? [];
  const lastElapsed = useRef<number | null>(null);
  const lastOffset = useRef(opts.session.offsetMs);

  useEffect(() => {
    let raf = 0;
    let lastRender = 0;
    let lastSecond: number | null = null;
    const frame = () => {
      const t = clockRef.current();
      const s = sessionRef.current;
      if (s.status === "running") {
        const e = elapsedMs(s, t);
        // A skip (here or from a phone) moves the offset: play the new segment's start cue once.
        const skipped = s.offsetMs !== lastOffset.current;
        if (skipped) {
          lastOffset.current = s.offsetMs;
          lastElapsed.current = e - 1;
        }
        const last = lastElapsed.current;
        // A large gap means a reload or a stall: don't replay old cues.
        if (last !== null && e > last && e - last < 1500 * speedRef.current) {
          if (!s.muted && !silentRef.current) {
            const voiceOn = isVoiceEnabled() && isVoiceReady() && voiceRef.current.length > 0;
            for (const cue of cuesBetween(cuesRef.current, last, e)) {
              if (!(voiceOn && SPOKEN_KINDS.has(cue.kind))) playCue(cue.kind);
            }
            if (voiceOn) {
              // Clips are handed over a little early and scheduled for their exact moment.
              // Earlier frames already covered up to last + lead; after a skip, start from here.
              const lead = voiceLeadMs() * speedRef.current;
              for (const v of voiceBetween(voiceRef.current, skipped ? last : last + lead, e + lead)) {
                speak(v.phrase, Math.max(0, v.atMs - e) / speedRef.current / 1000);
              }
            }
          }
        }
        lastElapsed.current = e;
      } else {
        lastOffset.current = s.offsetMs;
        lastElapsed.current = s.startedAt === null ? null : elapsedMs(s, t);
      }
      // Segments start on whole seconds, so the clock turns over when elapsed
      // does: redraw on that frame so the numbers land with the beeps and voice.
      const second = s.startedAt === null ? null : Math.floor(elapsedMs(s, t) / 1000);
      const turned = second !== lastSecond;
      lastSecond = second;
      const real = performance.now();
      if (turned || real - lastRender >= RENDER_EVERY_MS) {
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
