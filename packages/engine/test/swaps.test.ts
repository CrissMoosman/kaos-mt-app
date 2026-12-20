import { describe, expect, it } from "vitest";
import {
  FOCUS_OPTIONS,
  parseWorkoutJson,
  workoutFocus,
  EXAMPLE_WORKOUT_TEXT,
  compile,
  isKettlebell,
  missingBodyweight,
  parseWorkoutText,
  usesKettlebell,
  withoutKettlebell,
  workoutEquipment,
  type Workout,
} from "../src";

const example = parseWorkoutText(EXAMPLE_WORKOUT_TEXT, { name: "Example" }).workout;

/** The example with a bodyweight version on every kettlebell move, as a home workout must have. */
function homeVersion(): Workout {
  const alts: Record<string, string> = {};
  return {
    ...example,
    blocks: example.blocks.map((b) => ({
      ...b,
      exercises: b.exercises.map((e) =>
        isKettlebell(e) ? { ...e, bodyweightAlternative: (alts[e.name] ??= `Bodyweight ${e.name.replace(/kettlebell\s*/i, "")}`) } : e,
      ),
    })),
  };
}

describe("equipment swaps (acceptance test 16)", () => {
  const home = homeVersion();
  const swapped = withoutKettlebell(home);

  it("the example uses kettlebells and, once filled in, has a bodyweight version for each", () => {
    expect(usesKettlebell(example)).toBe(true);
    expect(missingBodyweight(example).length).toBeGreaterThan(0);
    expect(missingBodyweight(home)).toEqual([]);
  });

  it("replaces every kettlebell move with its bodyweight version", () => {
    expect(usesKettlebell(swapped)).toBe(false);
    const kbBefore = home.blocks.flatMap((b) => b.exercises.filter(isKettlebell));
    const swappedNames = swapped.blocks.flatMap((b) => b.exercises.filter((e) => e.swappedFrom));
    expect(swappedNames).toHaveLength(kbBefore.length);
    for (const e of swappedNames) expect(e.name).toBe(`Bodyweight ${e.swappedFrom!.replace(/kettlebell\s*/i, "")}`);
    expect(workoutEquipment(swapped).some((x) => /kettle/i.test(x))).toBe(false);
  });

  it("keeps the timing exactly", () => {
    const a = compile(home, { prepSec: 10 });
    const b = compile(swapped, { prepSec: 10 });
    expect(b.totalMs).toBe(a.totalMs);
    expect(b.segments.map((s) => [s.kind, s.startMs, s.durationMs])).toEqual(a.segments.map((s) => [s.kind, s.startMs, s.durationMs]));
  });

  it("leaves other moves and the original workout alone", () => {
    const before = JSON.stringify(home);
    withoutKettlebell(home);
    expect(JSON.stringify(home)).toBe(before);
    const others = (w: Workout) => w.blocks.flatMap((b) => b.exercises.filter((e) => !isKettlebell(e) && !e.swappedFrom).map((e) => e.name));
    expect(others(swapped)).toEqual(others(home));
  });

  it("lists equipment kettlebell first", () => {
    expect(workoutEquipment(home)[0]).toBe("Kettlebell");
  });
});

describe("focus tags", () => {
  const base: Workout = { id: "f", name: "Focus", blocks: [] };

  it("orders known tags, drops blanks and repeats, keeps custom ones last", () => {
    expect(workoutFocus({ ...base, focus: ["core", " Cardio ", "Hips", "", "Core", "Strength"] })).toEqual([
      "Cardio",
      "Strength",
      "core",
      "Hips",
    ]);
  });

  it("is empty for a workout without tags", () => {
    expect(workoutFocus(base)).toEqual([]);
    expect(FOCUS_OPTIONS).toContain("Cardio");
  });

  it("comes through a JSON import", () => {
    const { workout } = parseWorkoutJson(JSON.stringify({ name: "J", focus: ["Core", 3, " "], blocks: [] }));
    expect(workout.focus).toEqual(["Core"]);
  });
});
