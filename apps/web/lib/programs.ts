import type { SupabaseClient } from "@supabase/supabase-js";
import type { VersionRow } from "./db";
import { GYM_ID } from "./gym";
import { addDays, mondayOf } from "./library";

/**
 * Training programs: a block of weeks (four by default) planned from the
 * gym's workouts. Days are numbered from 0, the start date. Dates are plain
 * "YYYY-MM-DD" strings, like lib/library.ts.
 */

export const PROGRAM_WEEKS = 4;
export const MAX_NAME_LENGTH = 60;
export const MAX_DESCRIPTION_LENGTH = 500;
export const MAX_NOTE_LENGTH = 80;

export type ProgramDay = { day: number; workout_id: string | null; note: string };

export type Program = {
  id: string;
  name: string;
  description: string;
  starts_on: string;
  ends_on: string;
  weeks: number;
  updated_at: string;
  days: ProgramDay[];
  /** User ids of the members following it. */
  members: string[];
  /** Emails of members put on it before they signed in; they join it on first sign-in. */
  invites: string[];
};

/** What the editor saves; id is null for a new program. */
export type ProgramDraft = {
  id: string | null;
  name: string;
  description: string;
  starts_on: string;
  weeks: number;
  days: ProgramDay[];
  members: string[];
  invites: string[];
};

// ---------------------------------------------------------------------------
// Dates and status
// ---------------------------------------------------------------------------

export function endOf(startsOn: string, weeks: number): string {
  return addDays(startsOn, weeks * 7 - 1);
}

/** The Monday after today, or today when it is a Monday: where a new program starts by default. */
export function nextStart(today: string): string {
  const monday = mondayOf(today);
  return monday === today ? today : addDays(monday, 7);
}

export type ProgramStatus =
  | { kind: "upcoming"; daysUntil: number }
  | { kind: "running"; week: number; day: number }
  | { kind: "finished" };

export function programStatus(p: { starts_on: string; ends_on: string }, today: string): ProgramStatus {
  if (today < p.starts_on) return { kind: "upcoming", daysUntil: daysBetween(today, p.starts_on) };
  if (today > p.ends_on) return { kind: "finished" };
  const day = daysBetween(p.starts_on, today);
  return { kind: "running", week: Math.floor(day / 7) + 1, day };
}

export function statusLabel(s: ProgramStatus): string {
  switch (s.kind) {
    case "upcoming":
      return s.daysUntil === 1 ? "Starts tomorrow" : `Starts in ${s.daysUntil} days`;
    case "running":
      return `Running · week ${s.week}`;
    case "finished":
      return "Finished";
  }
}

/** Running programs first, then upcoming by start date, then finished ones, newest first. */
export function sortPrograms<T extends { starts_on: string; ends_on: string; name: string }>(list: T[], today: string): T[] {
  const rank = (p: T) => ({ running: 0, upcoming: 1, finished: 2 })[programStatus(p, today).kind];
  return [...list].sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r) return r;
    if (rank(a) === 2) return b.ends_on.localeCompare(a.ends_on);
    return a.starts_on.localeCompare(b.starts_on) || a.name.localeCompare(b.name);
  });
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** "Mon 5 Jan 2027". */
export function longDate(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** "Mon 5 Jan". */
export function shortDate(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

/** Days that have a workout or a note, in order. */
export function plannedDays(days: ProgramDay[]): ProgramDay[] {
  return days.filter((d) => d.workout_id || d.note.trim()).sort((a, b) => a.day - b.day);
}

/** Copies one week's plan over another, leaving the rest alone. */
export function copyWeek(days: ProgramDay[], from: number, to: number): ProgramDay[] {
  const kept = days.filter((d) => Math.floor(d.day / 7) !== to);
  const copied = days
    .filter((d) => Math.floor(d.day / 7) === from)
    .map((d) => ({ ...d, day: to * 7 + (d.day % 7) }));
  return plannedDays([...kept, ...copied]);
}

export function checkDraft(d: ProgramDraft): string | null {
  if (!d.name.trim()) return "Give the program a name.";
  if (d.name.trim().length > MAX_NAME_LENGTH) return `Keep the name to ${MAX_NAME_LENGTH} characters.`;
  if (d.description.trim().length > MAX_DESCRIPTION_LENGTH) return `Keep the description to ${MAX_DESCRIPTION_LENGTH} characters.`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.starts_on)) return "Pick a start date.";
  if (d.days.some((x) => x.note.trim().length > MAX_NOTE_LENGTH)) return `Keep day notes to ${MAX_NOTE_LENGTH} characters.`;
  return null;
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

type ProgramRow = Omit<Program, "days" | "members" | "invites"> & {
  training_program_days: ProgramDay[] | null;
  training_program_members: { user_id: string }[] | null;
  training_program_invites: { email: string }[] | null;
};

const COLUMNS =
  "id, name, description, starts_on, ends_on, weeks, updated_at, training_program_days(day, workout_id, note), training_program_members(user_id), training_program_invites(email)";

function fromRow(r: ProgramRow): Program {
  const { training_program_days, training_program_members, training_program_invites, ...rest } = r;
  return {
    ...rest,
    days: plannedDays(training_program_days ?? []),
    members: (training_program_members ?? []).map((m) => m.user_id),
    invites: (training_program_invites ?? []).map((m) => m.email),
  };
}

export async function loadPrograms(db: SupabaseClient): Promise<Program[]> {
  const { data, error } = await db.from("training_programs").select(COLUMNS).eq("organization_id", GYM_ID);
  if (error) throw error;
  return ((data ?? []) as unknown as ProgramRow[]).map(fromRow);
}

export async function loadProgram(db: SupabaseClient, id: string): Promise<Program | null> {
  const { data, error } = await db.from("training_programs").select(COLUMNS).eq("id", id).maybeSingle();
  if (error) throw error;
  return data ? fromRow(data as unknown as ProgramRow) : null;
}

/** Creates or replaces a program with its schedule; returns its id. */
export async function saveProgram(db: SupabaseClient, d: ProgramDraft): Promise<string> {
  const problem = checkDraft(d);
  if (problem) throw new Error(problem);
  const { data, error } = await db.rpc("save_training_program", {
    p_org: GYM_ID,
    p_id: d.id,
    p_name: d.name.trim(),
    p_description: d.description.trim(),
    p_starts_on: d.starts_on,
    p_weeks: d.weeks,
    p_days: plannedDays(d.days).map((x) => ({ day: x.day, workout_id: x.workout_id, note: x.note.trim() })),
    p_members: d.members,
    p_invites: d.invites,
  });
  if (error) throw error;
  return data as string;
}

export async function deleteProgram(db: SupabaseClient, id: string): Promise<void> {
  const { error } = await db.from("training_programs").delete().eq("id", id);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// The member's view
// ---------------------------------------------------------------------------

export type MyProgramDay = {
  day: number;
  note: string;
  workout_id: string | null;
  workout_name: string | null;
  /** The published version to play; null when the workout isn't ready (unpublished or removed). */
  version_id: string | null;
};

export type MyProgram = {
  id: string;
  name: string;
  description: string;
  starts_on: string;
  ends_on: string;
  weeks: number;
  days: MyProgramDay[];
};

export type Completion = { workout_id: string; on: string };

export type MyPrograms = {
  today: string;
  programs: MyProgram[];
  versions: VersionRow[];
  completions: Completion[];
};

export async function myPrograms(db: SupabaseClient, org = GYM_ID): Promise<MyPrograms> {
  const { data, error } = await db.rpc("my_programs", { p_org: org });
  if (error) throw error;
  return data as MyPrograms;
}

/**
 * Which of a program's days are done, from the member's finished workouts.
 * Each finished workout ticks off one day with that workout in the same
 * program week: the latest one not yet done on or before the day it was
 * finished, or else (done ahead of time) the next one. A skipped week stays
 * skipped.
 */
export function doneDays(p: { starts_on: string; ends_on: string; days: { day: number; workout_id: string | null }[] }, completions: Completion[]): Set<number> {
  const done = new Set<number>();
  const inProgram = completions
    .filter((c) => c.on >= p.starts_on && c.on <= p.ends_on)
    .sort((a, b) => a.on.localeCompare(b.on));
  for (const c of inProgram) {
    const at = daysBetween(p.starts_on, c.on);
    const week = Math.floor(at / 7);
    const open = p.days
      .filter((d) => d.workout_id === c.workout_id && !done.has(d.day) && Math.floor(d.day / 7) === week)
      .sort((a, b) => a.day - b.day);
    const pick = open.filter((d) => d.day <= at).pop() ?? open[0];
    if (pick) done.add(pick.day);
  }
  return done;
}

// ---------------------------------------------------------------------------
// Staff ticking program days off by hand
// ---------------------------------------------------------------------------

/**
 * When a workout ticked off by hand counts as done: midday on that day (well
 * inside the gym's date in any US time zone), or now if midday hasn't come
 * yet. It counts as one full run of the workout.
 */
export function manualCompletionTimes(day: string, totalMs: number, now = new Date()): { startedAt: string; finishedAt: string; activeMs: number } {
  const noon = new Date(`${day}T12:00:00`);
  const finished = noon.getTime() > now.getTime() ? now : noon;
  const activeMs = Math.max(0, Math.round(totalMs));
  return {
    startedAt: new Date(finished.getTime() - activeMs).toISOString(),
    finishedAt: finished.toISOString(),
    activeMs,
  };
}

/** Records a program workout as done on `day`, for someone who trained without the app. */
export async function markDayDone(db: SupabaseClient, version: Pick<VersionRow, "id" | "total_ms">, day: string): Promise<void> {
  const t = manualCompletionTimes(day, version.total_ms);
  const { error } = await db.rpc("record_completion", {
    p_client_id: crypto.randomUUID(),
    p_version_id: version.id,
    p_started_at: t.startedAt,
    p_finished_at: t.finishedAt,
    p_active_ms: t.activeMs,
    p_completed: true,
    p_no_kettlebell: false,
  });
  if (error) throw error;
}

/** Takes back the caller's finished runs of a workout on `day` (their own history only). */
export async function unmarkDayDone(db: SupabaseClient, workoutId: string, day: string): Promise<void> {
  const from = new Date(`${day}T00:00:00`).toISOString();
  const to = new Date(`${addDays(day, 1)}T00:00:00`).toISOString();
  const { error } = await db
    .from("workout_completions")
    .delete()
    .eq("workout_id", workoutId)
    .eq("completed", true)
    .gte("finished_at", from)
    .lt("finished_at", to);
  if (error) throw error;
}
