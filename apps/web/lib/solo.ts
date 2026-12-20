import type { SessionState, Workout } from "@kaos/engine";
import type { ClipPaths } from "./clips";

/**
 * The workout a member is playing on their own phone, kept in local storage
 * so it survives a reload or a dropped signal.
 */
export type SoloPlay = {
  clientId: string;
  versionId: string;
  /** The workout as played: kettlebell moves already swapped if asked. */
  workout: Workout;
  noKettlebell: boolean;
  clipPaths: ClipPaths;
  state: SessionState;
  /** Wall-clock start, for the history record. */
  startedWall: string | null;
  /** Set once the finish has been put in the history outbox. */
  recorded: boolean;
};

const KEY = "kaos.member.play";

export function readPlay(): SoloPlay | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as SoloPlay) : null;
  } catch {
    return null;
  }
}

export function savePlay(p: SoloPlay) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Storage full: the workout still runs, it just won't survive a reload.
  }
}

export function clearPlay() {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}

/** Time spent working out, pauses left out, in real milliseconds. */
export function activeMs(state: SessionState, clockNow: number, speed = 1): number {
  if (state.startedAt === null) return 0;
  const pausedNow = state.status === "paused" && state.pausedAt !== null ? clockNow - state.pausedAt : 0;
  return Math.max(0, (clockNow - state.startedAt - state.pausedTotalMs - pausedNow) / speed);
}

/** Below this, a stopped workout isn't worth a history entry. */
export const MIN_RECORD_MS = 60_000;
