import { isKettlebell } from "./builder";
import type { BlockExercise, Workout } from "./types";

/**
 * Equipment swaps for members training at home. With no kettlebell, every
 * kettlebell move becomes its bodyweight version; the timing never changes.
 */

/** Kettlebell moves in a workout that have no bodyweight version (should be none once published). */
export function missingBodyweight(workout: Workout): string[] {
  const names = new Set<string>();
  for (const b of workout.blocks) {
    if (b.type === "rest") continue;
    for (const e of b.exercises) if (isKettlebell(e) && !e.bodyweightAlternative?.trim()) names.add(e.name);
  }
  return [...names];
}

/** True when the workout uses a kettlebell anywhere. */
export function usesKettlebell(workout: Workout): boolean {
  return workout.blocks.some((b) => b.type !== "rest" && b.exercises.some(isKettlebell));
}

function swapExercise(e: BlockExercise): BlockExercise {
  const alt = e.bodyweightAlternative?.trim();
  if (!isKettlebell(e) || !alt) return e;
  const { exerciseId: _id, bodyweightAlternative: _alt, ...rest } = e;
  const equipment = (e.equipment ?? []).filter((x) => !/kettle\s*bell/i.test(x));
  return { ...rest, name: alt, equipment: equipment.length ? equipment : undefined, swappedFrom: e.name };
}

/** The same workout with every kettlebell move swapped for its bodyweight version. */
export function withoutKettlebell(workout: Workout): Workout {
  return {
    ...workout,
    blocks: workout.blocks.map((b) => (b.type === "rest" ? b : { ...b, exercises: b.exercises.map(swapExercise) })),
  };
}

/** Distinct equipment a workout needs, kettlebell first. */
export function workoutEquipment(workout: Workout): string[] {
  const set = new Set<string>();
  for (const b of workout.blocks) {
    if (b.type === "rest") continue;
    for (const e of b.exercises) {
      for (const x of e.equipment ?? []) set.add(x);
      if (isKettlebell(e) && !(e.equipment ?? []).length) set.add("Kettlebell");
    }
  }
  return [...set].sort((a, b) => Number(/kettle/i.test(b)) - Number(/kettle/i.test(a)) || a.localeCompare(b));
}
