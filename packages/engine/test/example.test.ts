import { describe, expect, it } from "vitest";
import { EXAMPLE_WORKOUT_TEXT, compile, parseWorkoutText, summarize } from "../src";

const MIN = 60_000;

describe("acceptance test 2: paste import of the example workout", () => {
  const { workout, warnings } = parseWorkoutText(EXAMPLE_WORKOUT_TEXT);

  it("reads it with no warnings", () => {
    expect(warnings).toEqual([]);
  });

  it("produces the 6 blocks from the spec", () => {
    expect(
      workout.blocks.map((b) => ({
        name: b.name,
        exercises: b.exercises.map((e) => e.name),
        workSec: b.workSec,
        rounds: b.rounds,
        restAfterSec: b.restAfterSec,
      })),
    ).toEqual([
      {
        name: "Cardio",
        exercises: ["Punching Jacks", "Boxing Pyramid", "Alternating Knees", "Punching Jacks"],
        workSec: 60,
        rounds: 1,
        restAfterSec: 60,
      },
      {
        name: "Core",
        exercises: ["Kettlebell Halos", "Kettlebell American Swings"],
        workSec: 30,
        rounds: 2,
        restAfterSec: 60,
      },
      {
        name: "Cardio",
        exercises: ["Alternating Check (Elbow to Knee)", "Alternating Teeps"],
        workSec: 60,
        rounds: 2,
        restAfterSec: 60,
      },
      {
        name: "Core",
        exercises: ["Kettlebell Side Swings", "Kettlebell High Pull"],
        workSec: 30,
        rounds: 2,
        restAfterSec: 60,
      },
      {
        name: "Cardio",
        exercises: ["Burpees", "Boxing Pyramid", "Punching Jacks", "Burpees"],
        workSec: 60,
        rounds: 1,
        restAfterSec: 60,
      },
      {
        name: "Core",
        exercises: ["Alternating Kettlebell Snatch", "Kettlebell Side Swings"],
        workSec: 30,
        rounds: 2,
        restAfterSec: undefined,
      },
    ]);
  });

  it("tags kettlebell moves with their equipment", () => {
    expect(workout.blocks[1]!.exercises[0]!.equipment).toEqual(["Kettlebell"]);
    expect(workout.blocks[0]!.exercises[0]!.equipment).toEqual([]);
  });
});

describe("acceptance test 1: example workout totals", () => {
  const { workout } = parseWorkoutText(EXAMPLE_WORKOUT_TEXT);
  const summary = summarize(workout);

  it("is 23:00 total, 18:00 work, 5:00 rest", () => {
    expect(summary.totalMs).toBe(23 * MIN);
    expect(summary.workMs).toBe(18 * MIN);
    expect(summary.restMs).toBe(5 * MIN);
  });

  it("has 24 work intervals and 11 unique exercises", () => {
    expect(summary.workIntervals).toBe(24);
    expect(summary.uniqueExercises).toHaveLength(11);
    expect(summary.equipment).toEqual(["Kettlebell"]);
  });

  it("matches the start times in the original text", () => {
    const { segments } = compile(workout);
    const startsMin = segments.map((s) => s.startMs / MIN);
    // Block 2 (Core) starts at 5:00 and block 6 at 21:00, as in the spec's table.
    expect(segments.find((s) => s.blockIndex === 1)!.startMs).toBe(5 * MIN);
    expect(segments.find((s) => s.blockIndex === 5)!.startMs).toBe(21 * MIN);
    expect(startsMin[0]).toBe(0);
  });

  it("adds a prep countdown without changing the workout totals", () => {
    const withPrep = compile(workout, { prepSec: 10 });
    expect(withPrep.totalMs).toBe(23 * MIN + 10_000);
    expect(withPrep.segments[0]!.kind).toBe("prep");
  });
});

describe("paste import edge cases", () => {
  it("handles uneven durations, a standalone rest and markdown noise", () => {
    const { workout, warnings } = parseWorkoutText(
      ["**Warm-Up - 3 minutes**", "- 0:00 - Jump rope", "- 2:00 - Shadow boxing", "Rest - 1 minute", "Rest - 30 seconds", "Heavy Bag - 3 minutes"].join("\n"),
    );
    expect(warnings).toEqual([]);
    expect(workout.blocks.map((b) => b.type)).toEqual(["intervals", "rest", "continuous"]);
    expect(workout.blocks[0]!.exercises.map((e) => e.workSec)).toEqual([120, 60]);
    expect(workout.blocks[0]!.restAfterSec).toBe(60);
    expect(summarize(workout).totalMs).toBe((3 + 1 + 0.5 + 3) * MIN);
  });

  it("warns about lines it can't read instead of failing", () => {
    const { workout, warnings } = parseWorkoutText("Cardio - 2 minutes\n0:00 - Burpees\nsomething odd\n1:00 - Teeps");
    expect(workout.blocks).toHaveLength(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("something odd");
  });
});
