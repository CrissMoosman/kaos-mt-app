import { describe, expect, it } from "vitest";
import { EXAMPLE_WORKOUT_TEXT, compile, parseWorkoutJson, parseWorkoutText, summarize } from "../src";

describe("JSON entry", () => {
  it("round-trips the example workout from text to JSON with the same timeline", () => {
    const fromText = parseWorkoutText(EXAMPLE_WORKOUT_TEXT, { name: "Example" }).workout;
    // What the paste page puts in the JSON box: no ids or colours.
    const json = JSON.stringify({ name: fromText.name, blocks: fromText.blocks.map(({ id: _i, color: _c, ...b }) => b) });
    const { workout, warnings } = parseWorkoutJson(json, { name: "Example" });
    expect(warnings).toEqual([]);
    expect(compile(workout)).toEqual(compile(fromText));
    expect(summarize(workout)).toMatchObject({ totalMs: 23 * 60_000, workIntervals: 24 });
  });

  it("accepts plain exercise names and a bare list of blocks", () => {
    const { workout, warnings } = parseWorkoutJson(
      JSON.stringify([
        { name: "Core", workSec: 30, rounds: 2, exercises: ["Kettlebell Halos", "Plank"], restAfterSec: 60 },
        { name: "Rest", workSec: 90 },
      ]),
    );
    expect(warnings).toEqual([]);
    expect(workout.blocks[0]).toMatchObject({ type: "intervals", rounds: 2, color: "#2f80ed" });
    expect(workout.blocks[0]!.exercises[0]!.equipment).toEqual(["Kettlebell"]);
    expect(workout.blocks[1]).toMatchObject({ type: "rest", workSec: 90, exercises: [] });
    expect(summarize(workout).totalMs).toBe((30 * 2 * 2 + 60 + 90) * 1000);
  });

  it("explains what's wrong instead of failing", () => {
    expect(parseWorkoutJson("{ blocks: [").warnings[0]).toMatch(/isn’t valid JSON/);
    expect(parseWorkoutJson('{"name": "x"}').warnings[0]).toMatch(/"blocks" list/);

    const { workout, warnings } = parseWorkoutJson(
      JSON.stringify({
        blocks: [
          { name: "No time", exercises: ["Burpees"] },
          { name: "No moves", workSec: 30 },
          { name: "Odd", workSec: 30, rounds: 2.5, type: "tabata", exercises: [{ workSec: 10 }, "Burpees"] },
          { name: "Typo", workSec: 99999, exercises: ["Burpees"] },
        ],
      }),
    );
    expect(workout.blocks.map((b) => b.name)).toEqual(["Odd"]);
    expect(workout.blocks[0]).toMatchObject({ type: "intervals", rounds: 1 });
    expect(warnings).toEqual([
      "Block 1 needs a workSec above 0, so it was skipped.",
      "Block 2 has no exercises, so it was skipped.",
      "Block 3, exercise 1 needs a name, so it was skipped.",
      'Block 3: unknown type "tabata", used intervals.',
      "Block 3: rounds must be a whole number from 1 to 50, used 1.",
      "Block 4: workSec must be a number of seconds from 0 to 3600; it was ignored.",
      "Block 4 needs a workSec above 0, so it was skipped.",
    ]);
  });
});
