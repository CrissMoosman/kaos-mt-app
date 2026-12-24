import type { SupabaseClient } from "@supabase/supabase-js";
import { GYM_ID } from "./gym";

/**
 * Library categories and the workout of the day and of the week.
 * Dates are the gym's own ("YYYY-MM-DD"), from the database's gym_today.
 */

export type Category = { id: string; name: string };
export type FeaturedKind = "day" | "week";
export type FeaturedRow = { kind: FeaturedKind; starts_on: string; workout_id: string };

export type LibraryExtras = {
  today: string;
  categories: Category[];
  /** workout id → category id, for categorised home workouts. */
  workoutCategory: Record<string, string>;
  /** Workout ids of today's and this week's picks. */
  day: string | null;
  week: string | null;
};

// ---------------------------------------------------------------------------
// Dates, as plain "YYYY-MM-DD" strings so time zones can't shift them.
// ---------------------------------------------------------------------------

function toUtc(day: string): Date {
  return new Date(`${day.slice(0, 10)}T00:00:00Z`);
}

function fromUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const d = toUtc(day);
  d.setUTCDate(d.getUTCDate() + n);
  return fromUtc(d);
}

/** The Monday that starts the week holding this day. */
export function mondayOf(day: string): string {
  const dow = toUtc(day).getUTCDay(); // 0 = Sunday
  return addDays(day, -((dow + 6) % 7));
}

/** "Wed 24 Dec" (or "Week of 22 Dec"). */
export function dayLabel(day: string, kind: FeaturedKind = "day"): string {
  const d = toUtc(day);
  const date = d.toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
  if (kind === "week") return `Week of ${date}`;
  return `${d.toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" })} ${date}`;
}

// ---------------------------------------------------------------------------
// Grouping the member library
// ---------------------------------------------------------------------------

export type Section<T> = { id: string | null; name: string; items: T[] };

/**
 * Splits workouts into the gym's categories, in the categories' order, with
 * the uncategorised ones last under "More workouts". Empty categories are left out.
 */
export function groupByCategory<T extends { workout_id: string }>(
  items: T[],
  categories: Category[],
  workoutCategory: Record<string, string>,
): Section<T>[] {
  const known = new Set(categories.map((c) => c.id));
  const sections: Section<T>[] = categories.map((c) => ({ id: c.id, name: c.name, items: [] }));
  const other: Section<T> = { id: null, name: categories.length ? "More workouts" : "All workouts", items: [] };
  for (const item of items) {
    const cat = workoutCategory[item.workout_id];
    const section = cat && known.has(cat) ? sections.find((s) => s.id === cat)! : other;
    section.items.push(item);
  }
  return [...sections, other].filter((s) => s.items.length > 0);
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

export async function libraryExtras(db: SupabaseClient, org = GYM_ID): Promise<LibraryExtras> {
  const { data, error } = await db.rpc("library_extras", { p_org: org });
  if (error) throw error;
  return data as LibraryExtras;
}

export async function gymToday(db: SupabaseClient, org = GYM_ID): Promise<string> {
  const { data, error } = await db.rpc("gym_today", { p_org: org });
  if (error) throw error;
  return data as string;
}

export async function loadCategories(db: SupabaseClient): Promise<Category[]> {
  const { data, error } = await db
    .from("workout_categories")
    .select("id, name")
    .eq("organization_id", GYM_ID)
    .is("archived_at", null);
  if (error) throw error;
  return ((data ?? []) as Category[]).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

function categoryError(e: { code?: string; message: string }, name: string): Error {
  return e.code === "23505" ? new Error(`There’s already a category called “${name}”.`) : new Error(e.message);
}

export async function addCategory(db: SupabaseClient, name: string): Promise<void> {
  const n = name.trim();
  const { error } = await db.from("workout_categories").insert({ organization_id: GYM_ID, name: n });
  if (error) throw categoryError(error, n);
}

export async function renameCategory(db: SupabaseClient, id: string, name: string): Promise<void> {
  const n = name.trim();
  const { error } = await db.from("workout_categories").update({ name: n }).eq("id", id);
  if (error) throw categoryError(error, n);
}

/** Removes a category; its workouts become uncategorised. */
export async function archiveCategory(db: SupabaseClient, id: string): Promise<void> {
  const { error } = await db.from("workout_categories").update({ archived_at: new Date().toISOString() }).eq("id", id);
  if (error) throw error;
}

export async function setWorkoutCategory(db: SupabaseClient, workoutId: string, categoryId: string | null): Promise<void> {
  const { error } = await db.from("workouts").update({ category_id: categoryId }).eq("id", workoutId);
  if (error) throw error;
}

/** Featured picks from this date on. */
export async function loadFeatured(db: SupabaseClient, from: string): Promise<FeaturedRow[]> {
  const { data, error } = await db
    .from("featured_workouts")
    .select("kind, starts_on, workout_id")
    .eq("organization_id", GYM_ID)
    .gte("starts_on", from)
    .order("starts_on");
  if (error) throw error;
  return (data ?? []) as FeaturedRow[];
}

/** Picks the workout for a day or week; null clears it. */
export async function setFeatured(db: SupabaseClient, kind: FeaturedKind, startsOn: string, workoutId: string | null): Promise<void> {
  const { error } = workoutId
    ? await db
        .from("featured_workouts")
        .upsert({ organization_id: GYM_ID, kind, starts_on: startsOn, workout_id: workoutId }, { onConflict: "organization_id,kind,starts_on" })
    : await db.from("featured_workouts").delete().eq("organization_id", GYM_ID).eq("kind", kind).eq("starts_on", startsOn);
  if (error) throw error;
}
