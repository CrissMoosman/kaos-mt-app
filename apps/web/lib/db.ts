"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { apply, compile, summarize, type Command, type SessionState, type Workout } from "@kaos/engine";
import { PREP_SEC } from "@/components/tv/TvPlayer";

import { GYM_ID } from "./gym";

export { GYM_ID };

export type Role = "admin" | "coach" | "member" | "display";

export type Room = { id: string; organization_id: string; name: string };

export type WorkoutRow = {
  id: string;
  organization_id: string;
  name: string;
  audience: Audience;
  draft: Workout;
  current_version: number | null;
  updated_at: string;
  pinned: boolean;
  /** Home library category; see lib/library.ts. */
  category_id: string | null;
  /** True when the saved draft differs from the published version members get. Only loaded where selected. */
  unpublished_changes?: boolean;
};

export type VersionRow = {
  id: string;
  workout_id: string;
  version: number;
  data: Workout;
  total_ms: number;
  work_intervals: number;
  equipment: string[];
  published_at: string;
};

export type SessionRow = {
  id: string;
  organization_id: string;
  room_id: string;
  workout_version_id: string;
  state: SessionState;
  seq: number;
  status: SessionState["status"];
  updated_at: string;
};

export type DisplayRow = {
  id: string;
  room_id: string;
  name: string;
  paired_at: string;
  /** The one TV in the room that rings the bells. */
  plays_audio: boolean;
  /** Last heartbeat from the TV; null if it never reported in. */
  last_seen_at: string | null;
  audio_armed: boolean;
};

export type CommandResult =
  | { ok: true; session: SessionRow }
  | { ok: false; reason: "stale" | "invalid" | "ended" | "engine"; session?: SessionRow };

/**
 * Runs a command through the timer engine, then stores it with
 * session_command. If someone else sent a command first, the database says
 * "stale" and returns the current session so the caller can show it.
 */
export async function sendCommand(
  db: SupabaseClient,
  session: SessionRow,
  workout: Workout,
  command: Command,
  now: number,
  next?: SessionState,
): Promise<CommandResult> {
  let state = next;
  if (!state) {
    const result = apply(compile(workout, { prepSec: PREP_SEC }), session.state, command, now);
    if (!result.ok) return { ok: false, reason: "engine" };
    state = result.state;
  }
  const { type, ...args } = command;
  const { data, error } = await db.rpc("session_command", {
    p_session_id: session.id,
    p_type: type,
    p_args: args,
    p_expected_seq: session.seq,
    p_state: state,
  });
  if (error) throw error;
  return data as CommandResult;
}

export type Audience = "class" | "home";

export type ExerciseRow = {
  id: string;
  name: string;
  category: string | null;
  equipment: string[];
  /** Bodyweight version, from exercise_alternatives. */
  bodyweight: string | null;
};

/** The gym's exercise library, kettlebell moves first. */
export async function loadLibrary(db: SupabaseClient): Promise<ExerciseRow[]> {
  const { data, error } = await db
    .from("exercises")
    .select("id, name, category, equipment, exercise_alternatives(name, kind)")
    .eq("organization_id", GYM_ID)
    .is("archived_at", null)
    .order("name");
  if (error) throw error;
  type Raw = { id: string; name: string; category: string | null; equipment: string[]; exercise_alternatives: { name: string; kind: string }[] };
  return ((data ?? []) as Raw[]).map((e) => ({
    id: e.id,
    name: e.name,
    category: e.category,
    equipment: e.equipment,
    bodyweight: e.exercise_alternatives.find((a) => a.kind === "bodyweight")?.name ?? null,
  }));
}

export async function createExercise(db: SupabaseClient, name: string, equipment: string[]): Promise<ExerciseRow> {
  const { data: auth } = await db.auth.getUser();
  const { data, error } = await db
    .from("exercises")
    .insert({
      organization_id: GYM_ID,
      name: name.trim(),
      equipment,
      category: equipment.includes("Kettlebell") ? "Kettlebell" : null,
      created_by: auth.user?.id,
    })
    .select("id, name, category, equipment")
    .single();
  if (error) {
    if (error.code === "23505") throw new Error(`“${name.trim()}” is already in the library.`);
    throw error;
  }
  return { ...(data as Omit<ExerciseRow, "bodyweight">), bodyweight: null };
}

/** Remembers an exercise's bodyweight version in the library. Empty text removes it. */
export async function saveBodyweight(db: SupabaseClient, exerciseId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  const { error } = trimmed
    ? await db.from("exercise_alternatives").upsert({ exercise_id: exerciseId, organization_id: GYM_ID, kind: "bodyweight", name: trimmed })
    : await db.from("exercise_alternatives").delete().eq("exercise_id", exerciseId).eq("kind", "bodyweight");
  if (error) throw error;
}

/**
 * Saves the draft, creating the workout on first save. Returns its id.
 * categoryId: the home library category; undefined leaves it as it is.
 */
export async function saveDraft(
  db: SupabaseClient,
  workout: Workout,
  audience: Audience,
  existingId?: string | null,
  categoryId?: string | null,
): Promise<string> {
  const category = categoryId === undefined ? {} : { category_id: audience === "home" ? categoryId : null };
  if (existingId) {
    const { error } = await db
      .from("workouts")
      .update({ name: workout.name, audience, draft: { ...workout, id: existingId }, ...category })
      .eq("id", existingId);
    if (error) throw error;
    return existingId;
  }
  const { data: auth } = await db.auth.getUser();
  if (!auth.user) throw new Error("Sign in to save workouts");
  const { data, error } = await db
    .from("workouts")
    .insert({ organization_id: GYM_ID, name: workout.name, audience, draft: workout, created_by: auth.user.id, ...category })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

/** Saves a workout from the builder or paste page and publishes it as a new version. */
export async function saveAndPublish(
  db: SupabaseClient,
  workout: Workout,
  existingId?: string | null,
  audience: Audience = "class",
  categoryId?: string | null,
): Promise<{ workoutId: string; version: VersionRow }> {
  const workoutId = await saveDraft(db, workout, audience, existingId, categoryId);
  const s = summarize(workout);
  const { data: version, error } = await db.rpc("publish_workout", {
    p_workout_id: workoutId,
    p_data: { ...workout, id: workoutId },
    p_totals: {
      totalMs: s.totalMs,
      workMs: s.workMs,
      restMs: s.restMs,
      workIntervals: s.workIntervals,
      equipment: s.equipment,
    },
  });
  if (error) throw error;
  return { workoutId, version: version as VersionRow };
}

/** Turns a Postgres or Supabase error into a sentence for the screen. */
export function errorText(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}
