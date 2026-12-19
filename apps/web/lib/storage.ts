import {
  EXAMPLE_WORKOUT_NAME,
  EXAMPLE_WORKOUT_TEXT,
  parseWorkoutText,
  type SessionState,
  type Workout,
} from "@kaos/engine";

/**
 * Week 1 keeps everything in the browser's local storage. Supabase replaces
 * this in weeks 3–6; the shapes stored here are the same ones it will hold.
 */

const WORKOUT_KEY = "kaos.workout.v1";
const SESSION_KEY = "kaos.session.v1";

export function exampleWorkout(): Workout {
  return parseWorkoutText(EXAMPLE_WORKOUT_TEXT, { id: "example-001", name: EXAMPLE_WORKOUT_NAME }).workout;
}

function read<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or disabled: the session still runs, it just won't survive a reload.
  }
}

export function loadWorkout(): Workout {
  return read<Workout>(WORKOUT_KEY) ?? exampleWorkout();
}

export function saveWorkout(workout: Workout) {
  write(WORKOUT_KEY, workout);
  clearSession();
}

interface StoredSession {
  workoutId: string;
  state: SessionState;
}

export function loadSession(workoutId: string): SessionState | null {
  const stored = read<StoredSession>(SESSION_KEY);
  return stored && stored.workoutId === workoutId ? stored.state : null;
}

export function saveSession(workoutId: string, state: SessionState) {
  write(SESSION_KEY, { workoutId, state } satisfies StoredSession);
}

export function clearSession() {
  try {
    window.localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}
