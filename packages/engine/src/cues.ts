import type { Timeline } from "./types";

export type CueKind =
  /** Single short beep: next exercise in the same block. */
  | "beep"
  /** One of the three short beeps in the last 3 seconds. */
  | "tick"
  /** 10 seconds left in a long interval. */
  | "warning"
  /** Boxing bell: work starts after prep or rest, or a new block begins. */
  | "bell"
  /** Double bell: rest begins. */
  | "doubleBell"
  /** Triple bell: workout complete. */
  | "tripleBell";

export interface Cue {
  atMs: number;
  kind: CueKind;
}

/** Long intervals get a 10-second warning; shorter ones only the final ticks. */
const WARNING_MIN_DURATION_MS = 30_000;

/** Every audio cue in a timeline, in time order. Recompute after a "+30 s". */
export function cueSchedule(timeline: Timeline): Cue[] {
  const cues: Cue[] = [];
  const segs = timeline.segments;

  segs.forEach((s, i) => {
    const end = s.startMs + s.durationMs;
    const prev = segs[i - 1];

    if (s.kind === "work") {
      const newBlock = !prev || prev.kind !== "work" || prev.blockIndex !== s.blockIndex;
      cues.push({ atMs: s.startMs, kind: newBlock ? "bell" : "beep" });
    } else if (s.kind === "rest") {
      cues.push({ atMs: s.startMs, kind: "doubleBell" });
    }

    if (s.kind !== "prep" && s.durationMs >= WARNING_MIN_DURATION_MS) {
      cues.push({ atMs: end - 10_000, kind: "warning" });
    }
    for (const k of [3, 2, 1]) {
      if (s.durationMs > k * 1000 + 500) cues.push({ atMs: end - k * 1000, kind: "tick" });
    }
  });

  if (segs.length > 0) cues.push({ atMs: timeline.totalMs, kind: "tripleBell" });
  return cues.sort((a, b) => a.atMs - b.atMs);
}

/**
 * Cues due in the window (fromMs, toMs]. Calling this with back-to-back windows
 * plays each cue exactly once; callers should skip windows that jump (a skip or
 * a reload) so old cues don't replay.
 */
export function cuesBetween(cues: Cue[], fromMs: number, toMs: number): Cue[] {
  if (toMs <= fromMs) return [];
  return cues.filter((c) => c.atMs > fromMs && c.atMs <= toMs);
}

/** Spoken coaching cues: the counts, "Work", "Half way there" and "10 seconds". */
export type VoicePhrase = "3" | "2" | "1" | "Work" | "Half way there" | "10 seconds";

export interface VoiceCue {
  atMs: number;
  phrase: VoicePhrase;
}

/** Shorter work intervals don't get "Half way there". */
const HALFWAY_MIN_DURATION_MS = 16_000;

/**
 * Every spoken cue in a timeline, in time order. The counts land on the
 * moment the clock turns to 3, 2 and 1 (it rounds up), and "Work" on the
 * first instant of each work interval, so "3, 2, 1, Work" runs with the clock.
 */
export function voiceSchedule(timeline: Timeline): VoiceCue[] {
  const cues: VoiceCue[] = [];
  for (const s of timeline.segments) {
    const end = s.startMs + s.durationMs;
    if (s.kind === "work") {
      cues.push({ atMs: s.startMs, phrase: "Work" });
      if (s.durationMs >= HALFWAY_MIN_DURATION_MS) {
        cues.push({ atMs: s.startMs + Math.round(s.durationMs / 2), phrase: "Half way there" });
      }
    }
    if (s.kind !== "prep" && s.durationMs >= WARNING_MIN_DURATION_MS) {
      cues.push({ atMs: end - 10_000, phrase: "10 seconds" });
    }
    for (const k of [3, 2, 1] as const) {
      if (s.durationMs > k * 1000 + 500) cues.push({ atMs: end - k * 1000, phrase: String(k) as VoicePhrase });
    }
  }
  return cues.sort((a, b) => a.atMs - b.atMs);
}

/** Voice cues due in the window (fromMs, toMs]; same rules as `cuesBetween`. */
export function voiceBetween(cues: VoiceCue[], fromMs: number, toMs: number): VoiceCue[] {
  if (toMs <= fromMs) return [];
  return cues.filter((c) => c.atMs > fromMs && c.atMs <= toMs);
}
