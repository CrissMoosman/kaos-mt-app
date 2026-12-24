import { describe, expect, it } from "vitest";
import { applyGlossary, cleanGlossary, mergeGlossary, parseWorkoutJson, parseWorkoutText, termsIn } from "../src";

const GYM = [
  { term: "KB", meaning: "Kettlebell" },
  { term: "SDHP", meaning: "Sumo deadlift high pull" },
  { term: "RDL", meaning: "Romanian deadlift" },
];

describe("abbreviations", () => {
  it("matches whole words only, ignoring case, in the order they appear", () => {
    expect(termsIn("kb SDHP", GYM).map((g) => g.term)).toEqual(["KB", "SDHP"]);
    expect(termsIn("Kebab swings, KBs", GYM)).toEqual([]);
    expect(termsIn("1-arm KB/RDL", GYM).map((g) => g.term)).toEqual(["KB", "RDL"]);
  });

  it("reads key lines in pasted text and keeps the gym's terms the workout uses", () => {
    const { workout, warnings } = parseWorkoutText(
      [
        "Strength - 2 minutes",
        "0:00 - KB SDHP",
        "1:00 - DL Swings",
        "",
        "Key:",
        "DL = Deadlift",
        "SDHP = Sumo deadlift high-pull to chin",
        "OH = Overhead",
      ].join("\n"),
      { glossary: GYM },
    );
    expect(warnings).toEqual([]);
    expect(workout.blocks[0]!.exercises.map((e) => e.name)).toEqual(["KB SDHP", "DL Swings"]);
    // Used terms first, in order; the paste's own meaning beats the gym's; unused key lines stay; unused gym terms don't.
    expect(workout.glossary).toEqual([
      { term: "KB", meaning: "Kettlebell" },
      { term: "SDHP", meaning: "Sumo deadlift high-pull to chin" },
      { term: "DL", meaning: "Deadlift" },
      { term: "OH", meaning: "Overhead" },
    ]);
  });

  it("leaves the glossary off when nothing matches", () => {
    const { workout } = parseWorkoutText("Cardio - 1 minute\n0:00 - Punching Jacks", { glossary: GYM });
    expect(workout.glossary).toBeUndefined();
  });

  it("carries the glossary through JSON and drops malformed entries", () => {
    const { workout, warnings } = parseWorkoutJson(
      JSON.stringify({
        blocks: [{ name: "Legs", workSec: 30, exercises: ["RDL", "Goblet squat"] }],
        glossary: [{ term: "GS", meaning: "Goblet squat" }, { term: "", meaning: "x" }, "nope"],
      }),
      { glossary: GYM },
    );
    expect(warnings).toEqual([]);
    expect(workout.glossary).toEqual([
      { term: "RDL", meaning: "Romanian deadlift" },
      { term: "GS", meaning: "Goblet squat" },
    ]);
  });

  it("refreshes a saved workout's key: its own meanings win, unused terms drop", () => {
    const saved = parseWorkoutText("Legs - 1 minute\n0:00 - KB RDL").workout;
    const withOld = { ...saved, glossary: [{ term: "RDL", meaning: "Stiff-leg deadlift" }, { term: "OH", meaning: "Overhead" }] };
    const fresh = applyGlossary(withOld, mergeGlossary(GYM, withOld.glossary));
    expect(fresh.glossary).toEqual([
      { term: "KB", meaning: "Kettlebell" },
      { term: "RDL", meaning: "Stiff-leg deadlift" },
    ]);
    expect(cleanGlossary([{ term: " kb ", meaning: " Kettlebell " }, { term: "KB", meaning: "Kettle bell" }])).toEqual([
      { term: "KB", meaning: "Kettle bell" },
    ]);
  });
});
