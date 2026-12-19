import type { Segment, Timeline } from "./types";

/**
 * A live session is a small record. Every screen works out the current second
 * from it and the clock, so screens never drift and a reload resumes exactly.
 *
 *   elapsed = now − startedAt − pausedTime + offset
 *
 * Skips move `offsetMs`; "+30 s" adds to one segment's length in `extensions`.
 * The saved workout never changes.
 */

export type SessionStatus = "lobby" | "running" | "paused" | "ended";

export interface SessionState {
  status: SessionStatus;
  startedAt: number | null;
  pausedAt: number | null;
  pausedTotalMs: number;
  /** Net time jumped by next / previous / restart, in ms. */
  offsetMs: number;
  /** Extra ms added to a segment, by base segment index. */
  extensions: Record<number, number>;
  /**
   * Rests the coach added during the class: ms of rest after the base segment
   * with this index. Missing in sessions saved before it existed.
   */
  insertedRests?: Record<number, number>;
  muted: boolean;
  /** Bumps on every accepted command; a command sent with an older seq is rejected. */
  seq: number;
}

export type Command =
  | { type: "start" }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "next" }
  | { type: "previous" }
  | { type: "restartBlock" }
  | { type: "extend"; sec: number }
  | { type: "insertRest"; sec: number }
  | { type: "mute"; muted?: boolean }
  | { type: "end" };

export function newSession(): SessionState {
  return {
    status: "lobby",
    startedAt: null,
    pausedAt: null,
    pausedTotalMs: 0,
    offsetMs: 0,
    extensions: {},
    insertedRests: {},
    muted: false,
    seq: 0,
  };
}

/**
 * The timeline with live changes applied: "+30 s" extensions lengthen a
 * segment, and added rests become new segments. Later segments shift.
 */
export function effectiveTimeline(
  base: Timeline,
  extensions: Record<number, number>,
  insertedRests: Record<number, number> = {},
): Timeline {
  if (Object.keys(extensions).length === 0 && Object.keys(insertedRests).length === 0) return base;
  let t = 0;
  const segments: Segment[] = [];
  for (const s of base.segments) {
    const durationMs = s.durationMs + (extensions[s.index] ?? 0);
    segments.push({ ...s, index: segments.length, baseIndex: s.index, startMs: t, durationMs });
    t += durationMs;
    const rest = insertedRests[s.index] ?? 0;
    if (rest > 0) {
      segments.push({
        index: segments.length,
        baseIndex: s.index,
        inserted: true,
        kind: "rest",
        label: "Rest",
        blockIndex: s.blockIndex,
        blockName: s.blockName,
        round: s.round,
        rounds: s.rounds,
        exerciseIndex: -1,
        restAfterBlock: s.restAfterBlock,
        startMs: t,
        durationMs: rest,
      });
      t += rest;
    }
  }
  return { segments, totalMs: t };
}

/** Shorthand for `effectiveTimeline` with a session's live changes. */
export function liveTimeline(base: Timeline, state: SessionState): Timeline {
  return effectiveTimeline(base, state.extensions, state.insertedRests);
}

export function elapsedMs(state: SessionState, now: number): number {
  if (state.startedAt === null) return 0;
  const pausedNow = state.status === "paused" && state.pausedAt !== null ? now - state.pausedAt : 0;
  return Math.max(0, now - state.startedAt - state.pausedTotalMs - pausedNow + state.offsetMs);
}

export interface Position {
  elapsedMs: number;
  done: boolean;
  segment: Segment | null;
  next: Segment | null;
  segmentElapsedMs: number;
  segmentRemainingMs: number;
  /** Time left in the current block's work (excludes the rest after it). */
  blockRemainingMs: number;
  totalRemainingMs: number;
  /** 0–1 through the whole workout. */
  progress: number;
}

export function segmentAt(timeline: Timeline, elapsed: number): Segment | null {
  const segs = timeline.segments;
  if (elapsed >= timeline.totalMs || segs.length === 0) return null;
  let lo = 0;
  let hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid]!.startMs <= elapsed) lo = mid;
    else hi = mid - 1;
  }
  return segs[lo] ?? null;
}

/** Pass the effective timeline (see `effectiveTimeline`). */
export function position(timeline: Timeline, state: SessionState, now: number): Position {
  const elapsed = elapsedMs(state, now);
  const segment = state.status === "ended" ? null : segmentAt(timeline, elapsed);
  const done = state.status !== "lobby" && segment === null;

  if (!segment) {
    return {
      elapsedMs: Math.min(elapsed, timeline.totalMs),
      done,
      segment: null,
      next: state.status === "lobby" ? (timeline.segments[0] ?? null) : null,
      segmentElapsedMs: 0,
      segmentRemainingMs: 0,
      blockRemainingMs: 0,
      totalRemainingMs: state.status === "lobby" ? timeline.totalMs : 0,
      progress: done ? 1 : 0,
    };
  }

  const segEnd = segment.startMs + segment.durationMs;
  let blockEnd = segEnd;
  if (segment.kind !== "prep" && !segment.restAfterBlock) {
    for (let i = segment.index + 1; i < timeline.segments.length; i++) {
      const s = timeline.segments[i]!;
      if (s.blockIndex !== segment.blockIndex || s.restAfterBlock) break;
      blockEnd = s.startMs + s.durationMs;
    }
  }

  return {
    elapsedMs: elapsed,
    done: false,
    segment,
    next: timeline.segments[segment.index + 1] ?? null,
    segmentElapsedMs: elapsed - segment.startMs,
    segmentRemainingMs: segEnd - elapsed,
    blockRemainingMs: blockEnd - elapsed,
    totalRemainingMs: timeline.totalMs - elapsed,
    progress: timeline.totalMs > 0 ? elapsed / timeline.totalMs : 0,
  };
}

export type ApplyResult =
  | { ok: true; state: SessionState }
  | { ok: false; state: SessionState; reason: "stale" | "invalid" };

/** Live extensions and added rests: whole seconds, up to 10 minutes. */
const validSec = (sec: number) => Number.isFinite(sec) && sec > 0 && sec <= 600;

/** Within this much of a segment's start, "previous" goes back one more segment. */
const PREVIOUS_GRACE_MS = 3000;

/**
 * Applies one command. Pass `expectedSeq` (the seq the sender last saw) so that
 * two coaches tapping Next at the same moment skip one segment, not two.
 */
export function apply(
  base: Timeline,
  state: SessionState,
  command: Command,
  now: number,
  expectedSeq?: number,
): ApplyResult {
  if (expectedSeq !== undefined && expectedSeq !== state.seq) {
    return { ok: false, state, reason: "stale" };
  }
  const accept = (changes: Partial<SessionState>): ApplyResult => ({
    ok: true,
    state: { ...state, ...changes, seq: state.seq + 1 },
  });
  const reject = (): ApplyResult => ({ ok: false, state, reason: "invalid" });

  const live = state.status === "running" || state.status === "paused";
  const timeline = liveTimeline(base, state);
  const elapsed = elapsedMs(state, now);
  const current = segmentAt(timeline, elapsed);
  const jumpTo = (targetMs: number) =>
    accept({ offsetMs: state.offsetMs + (Math.max(0, targetMs) - elapsed) });

  // Adds time to the segment on screen, wherever its length is stored.
  const lengthen = (seg: Segment, ms: number): ApplyResult => {
    const key = seg.baseIndex ?? seg.index;
    if (seg.inserted) {
      const rests = state.insertedRests ?? {};
      return accept({ insertedRests: { ...rests, [key]: (rests[key] ?? 0) + ms } });
    }
    return accept({ extensions: { ...state.extensions, [key]: (state.extensions[key] ?? 0) + ms } });
  };

  switch (command.type) {
    case "start":
      if (state.status !== "lobby") return reject();
      return accept({ status: "running", startedAt: now });

    case "pause":
      if (state.status !== "running" || !current) return reject();
      return accept({ status: "paused", pausedAt: now });

    case "resume":
      if (state.status !== "paused" || state.pausedAt === null) return reject();
      return accept({
        status: "running",
        pausedAt: null,
        pausedTotalMs: state.pausedTotalMs + (now - state.pausedAt),
      });

    case "next":
      if (!live || !current) return reject();
      return jumpTo(current.startMs + current.durationMs);

    case "previous": {
      if (!live) return reject();
      if (!current) {
        const last = timeline.segments[timeline.segments.length - 1];
        return last ? jumpTo(last.startMs) : reject();
      }
      const intoSegment = elapsed - current.startMs;
      const prev = timeline.segments[current.index - 1];
      if (intoSegment > PREVIOUS_GRACE_MS || !prev) return jumpTo(current.startMs);
      return jumpTo(prev.startMs);
    }

    case "restartBlock": {
      if (!live || !current) return reject();
      if (current.kind === "prep") return jumpTo(current.startMs);
      const first = timeline.segments.find(
        (s) => s.blockIndex === current.blockIndex && !s.restAfterBlock,
      );
      return jumpTo((first ?? current).startMs);
    }

    case "extend":
      if (!live || !current || !validSec(command.sec)) return reject();
      return lengthen(current, command.sec * 1000);

    case "insertRest": {
      if (!live || !current || !validSec(command.sec)) return reject();
      // Already resting: make this rest longer instead of stacking another.
      if (current.kind === "rest") return lengthen(current, command.sec * 1000);
      // Otherwise rest once the current exercise ends.
      const key = current.baseIndex ?? current.index;
      const rests = state.insertedRests ?? {};
      return accept({ insertedRests: { ...rests, [key]: (rests[key] ?? 0) + command.sec * 1000 } });
    }

    case "mute":
      return accept({ muted: command.muted ?? !state.muted });

    case "end":
      if (state.status === "lobby" || state.status === "ended") return reject();
      return accept({ status: "ended", pausedAt: null });
  }
}
