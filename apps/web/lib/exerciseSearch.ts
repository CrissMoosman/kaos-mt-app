import type { ExerciseRow } from "./db";

/** Kettlebell moves first (the gym programs them by default), then alphabetical. */
export function rankExercises(library: ExerciseRow[], query: string): ExerciseRow[] {
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const kb = (e: ExerciseRow) => (e.equipment.includes("Kettlebell") ? 0 : 1);
  return library
    .filter((e) => words.every((w) => e.name.toLowerCase().includes(w)))
    .sort((a, b) => {
      const starts = Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q));
      return kb(a) - kb(b) || starts || a.name.localeCompare(b.name);
    });
}
