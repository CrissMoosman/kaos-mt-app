import { describe, expect, it } from "vitest";
import {
  BLOCK_PRESETS,
  EXAMPLE_WORKOUT_TEXT,
  blockDurationSec,
  blockFromPreset,
  compile,
  lintWorkout,
  moveItem,
  parseWorkoutText,
  restAfterSec,
  type Workout,
} from "../src";

const example = parseWorkoutText(EXAMPLE_WORKOUT_TEXT, { name: "Example" }).workout;

describe("presets", () => {
  it("make the shapes the spec names, with lengths that match their hints", () => {
    const len = (id: string) => blockDurationSec(blockFromPreset(id));
    expect(len("four-by-60")).toBe(240);
    expect(len("ab-alternating")).toBe(120);
    expect(len("five-rounds")).toBe(5 * 180 + 4 * 60);
    expect(len("rest")).toBe(120);
    for (const p of BLOCK_PRESETS) {
      const mins = Math.floor(blockDurationSec(blockFromPreset(p.id)) / 60);
      if (/^\d+:\d\d/.test(p.hint)) expect(p.hint.startsWith(`${mins}:`)).toBe(true);
    }
  });

  it("give every new block its own id", () => {
    const ids = new Set(Array.from({ length: 50 }, () => blockFromPreset("custom").id));
    expect(ids.size).toBe(50);
  });
});

describe("block lengths", () => {
  it("agree with the compiled timeline for the example workout", () => {
    const sum = example.blocks.reduce((t, b, i) => t + blockDurationSec(b) + restAfterSec(example, i), 0);
    expect(sum * 1000).toBe(compile(example).totalMs);
  });
});

describe("moveItem", () => {
  it("moves up and down and ignores moves off the end", () => {
    expect(moveItem([1, 2, 3], 0, 2)).toEqual([2, 3, 1]);
    expect(moveItem([1, 2, 3], 2, 0)).toEqual([3, 1, 2]);
    expect(moveItem([1, 2, 3], 2, 3)).toEqual([1, 2, 3]);
  });
});

describe("warnings", () => {
  it("finds nothing wrong with the example as a class workout", () => {
    expect(lintWorkout(example, { audience: "class" })).toEqual([]);
  });

  it("asks for bodyweight versions of kettlebell moves in a home workout", () => {
    const errors = lintWorkout(example, { audience: "home" }).filter((w) => w.level === "error");
    expect(errors.map((e) => e.message)).toContain(
      "Kettlebell Halos needs a bodyweight version before this home workout can be published.",
    );
    const fixed: Workout = {
      ...example,
      blocks: example.blocks.map((b) => ({
        ...b,
        exercises: b.exercises.map((e) => ({ ...e, bodyweightAlternative: "Squat jumps" })),
      })),
    };
    expect(lintWorkout(fixed, { audience: "home" })).toEqual([]);
  });

  it("flags missing rest, blank names, double rest and an empty workout", () => {
    const w: Workout = {
      id: "w",
      name: "W",
      blocks: [
        { ...blockFromPreset("four-by-60"), restAfterSec: 0, exercises: [{ name: "Burpees" }, { name: "" }] },
        { ...blockFromPreset("custom"), exercises: [{ name: "Plank" }] },
        blockFromPreset("rest"),
        blockFromPreset("rest"),
      ],
    };
    expect(lintWorkout(w).map((x) => `${x.level}: ${x.message}`)).toEqual([
      "error: Block 1 (Cardio): exercise 2 needs a name.",
      "warning: No rest between blocks 1 and 2.",
      "warning: Blocks 3 and 4 are both rest.",
      "warning: The workout ends with rest.",
    ]);
    expect(lintWorkout({ id: "e", name: "E", blocks: [] })[0]?.message).toBe("Add at least one block.");
  });
});
