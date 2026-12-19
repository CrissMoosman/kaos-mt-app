"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { apply, compile, summarize, type Command, type SessionState, type Workout } from "@kaos/engine";
import { PREP_SEC } from "@/components/tv/TvPlayer";

export const GYM_ID = "00000000-0000-4000-8000-000000000001";

export type Role = "admin" | "coach" | "member" | "display";

export type Room = { id: string; organization_id: string; name: string };

export type WorkoutRow = {
  id: string;
  organization_id: string;
  name: string;
  audience: "class" | "home";
  draft: Workout;
  current_version: number | null;
  updated_at: string;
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

export type DisplayRow = { id: string; room_id: string; name: string; paired_at: string };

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

/** Saves a workout from the builder or paste page and publishes it as a new version. */
export async function saveAndPublish(
  db: SupabaseClient,
  workout: Workout,
  existingId?: string,
): Promise<{ workoutId: string; version: VersionRow }> {
  const { data: auth } = await db.auth.getUser();
  if (!auth.user) throw new Error("Sign in to save workouts");

  let workoutId = existingId;
  if (!workoutId) {
    const { data, error } = await db
      .from("workouts")
      .insert({ organization_id: GYM_ID, name: workout.name, draft: workout, created_by: auth.user.id })
      .select("id")
      .single();
    if (error) throw error;
    workoutId = data.id as string;
  }

  const s = summarize(workout);
  const data = { ...workout, id: workoutId };
  const { data: version, error } = await db.rpc("publish_workout", {
    p_workout_id: workoutId,
    p_data: data,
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
