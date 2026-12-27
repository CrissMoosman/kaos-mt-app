"use client";

import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { errorText, type WorkoutRow } from "@/lib/db";
import { UnpublishedPill } from "@/components/coach/UnpublishedPill";
import {
  addCategory,
  addDays,
  archiveCategory,
  dayLabel,
  gymToday,
  loadCategories,
  loadFeatured,
  mondayOf,
  renameCategory,
  setFeatured,
  setWorkoutCategory,
  type Category,
  type FeaturedKind,
  type FeaturedRow,
} from "@/lib/library";

const DAYS_AHEAD = 7;
const WEEKS_AHEAD = 4;

/**
 * The coach dashboard's home library section: the workout of the day and of
 * the week, planned ahead, and the categories members browse by.
 */
export function LibraryPlanner(props: { db: SupabaseClient; workouts: WorkoutRow[]; onChanged: () => Promise<void> }) {
  const { db, workouts } = props;
  const [today, setToday] = useState<string | null>(null);
  const [featured, setFeaturedRows] = useState<FeaturedRow[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [newCategory, setNewCategory] = useState("");

  const load = useCallback(async () => {
    try {
      const t = await gymToday(db);
      const [f, c] = await Promise.all([loadFeatured(db, mondayOf(t)), loadCategories(db)]);
      setToday(t);
      setFeaturedRows(f);
      setCategories(c);
    } catch (e) {
      setError(errorText(e));
    }
  }, [db]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (f: () => Promise<unknown>, refreshWorkouts = false) => {
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(errorText(e));
    }
    await load();
    if (refreshWorkouts) await props.onChanged();
  };

  const home = workouts.filter((w) => w.audience === "home");
  const published = home.filter((w) => w.current_version).sort((a, b) => a.name.localeCompare(b.name));
  const pick = (kind: FeaturedKind, on: string) => featured.find((f) => f.kind === kind && f.starts_on === on)?.workout_id ?? "";

  const planner = (kind: FeaturedKind, dates: string[]) => (
    <table className="blocks featured-plan">
      <tbody>
        {dates.map((d, i) => {
          const value = pick(kind, d);
          return (
            <tr key={d}>
              <td className={i === 0 ? "featured-now" : "muted"}>
                {i === 0 ? (kind === "day" ? "Today" : "This week") : dayLabel(d, kind)}
              </td>
              <td>
                <select
                  aria-label={`${kind === "day" ? "Workout of the day" : "Workout of the week"}, ${dayLabel(d, kind)}`}
                  value={value}
                  onChange={(e) => void run(() => setFeatured(db, kind, d, e.target.value || null))}
                >
                  <option value="">None</option>
                  {published.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                  {value && !published.some((w) => w.id === value) && <option value={value}>(no longer in the library)</option>}
                </select>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <section id="library">
      <h2>Home library</h2>
      <p className="muted">
        Members see the workout of the day and of the week at the top of their library, then every home workout grouped by
        category.
      </p>
      {error && <p className="error">{error}</p>}

      {today && (
        <div className="featured-grid">
          <div className="card">
            <h3>Workout of the day</h3>
            {published.length === 0 ? (
              <p className="muted small">Publish a home workout to feature it here.</p>
            ) : (
              planner("day", Array.from({ length: DAYS_AHEAD }, (_, i) => addDays(today, i)))
            )}
          </div>
          <div className="card">
            <h3>Workout of the week</h3>
            {published.length === 0 ? (
              <p className="muted small">Publish a home workout to feature it here.</p>
            ) : (
              planner("week", Array.from({ length: WEEKS_AHEAD }, (_, i) => addDays(mondayOf(today), 7 * i)))
            )}
            <p className="muted small">Weeks run Monday to Sunday.</p>
          </div>
        </div>
      )}

      <div className="card">
        <h3>Categories</h3>
        {categories.length === 0 && <p className="muted small">No categories yet. Add one, then put home workouts in it.</p>}
        <ul className="category-list">
          {categories.map((c) => (
            <li key={c.id}>
              <strong>{c.name}</strong>{" "}
              <span className="muted small">
                {home.filter((w) => w.category_id === c.id).length} workout
                {home.filter((w) => w.category_id === c.id).length === 1 ? "" : "s"}
              </span>{" "}
              <button
                className="link-btn"
                onClick={() => {
                  const name = window.prompt("Category name", c.name)?.trim();
                  if (name && name !== c.name) void run(() => renameCategory(db, c.id, name));
                }}
              >
                Rename
              </button>{" "}
              <button
                className="link-btn"
                onClick={() => {
                  if (window.confirm(`Remove “${c.name}”? Its workouts stay in the library, without a category.`))
                    void run(() => archiveCategory(db, c.id), true);
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <form
          className="pair-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await addCategory(db, newCategory);
              setNewCategory("");
            });
          }}
        >
          <label className="field">
            <span>New category</span>
            <input value={newCategory} maxLength={40} onChange={(e) => setNewCategory(e.target.value)} placeholder="e.g. Kettlebell" />
          </label>
          <button className="btn secondary" disabled={!newCategory.trim()}>
            Add category
          </button>
        </form>

        {home.length > 0 && categories.length > 0 && (
          <>
            <h3>Home workouts</h3>
            <table className="blocks">
              <tbody>
                {home.map((w) => (
                  <tr key={w.id}>
                    <td>
                      <strong>{w.name}</strong>
                      {!w.current_version && <span className="muted small"> · draft</span>}
                      {w.unpublished_changes && (
                        <>
                          {" "}
                          <UnpublishedPill />
                        </>
                      )}
                    </td>
                    <td className="actions-cell">
                      <select
                        aria-label={`Category for ${w.name}`}
                        value={w.category_id ?? ""}
                        onChange={(e) => void run(() => setWorkoutCategory(db, w.id, e.target.value || null), true)}
                      >
                        <option value="">No category</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </section>
  );
}
