import { describe, expect, it } from "vitest";
import { formatDuration, parseDuration } from "../lib/duration";
import { rankExercises } from "../lib/exerciseSearch";

describe("time fields", () => {
  it("read times the way coaches type them", () => {
    expect(parseDuration("45")).toBe(45);
    expect(parseDuration("45s")).toBe(45);
    expect(parseDuration("1:30")).toBe(90);
    expect(parseDuration("2 min")).toBe(120);
    expect(parseDuration("1.5m")).toBe(90);
    expect(parseDuration("3 minutes")).toBe(180);
    expect(parseDuration("")).toBeNull();
    expect(parseDuration("soon")).toBeNull();
  });

  it("show seconds under a minute and m:ss above", () => {
    expect(formatDuration(30)).toBe("30s");
    expect(formatDuration(60)).toBe("1:00");
    expect(formatDuration(195)).toBe("3:15");
  });
});

describe("exercise search", () => {
  const lib = [
    { id: "1", name: "Burpees", category: null, equipment: [], bodyweight: null },
    { id: "2", name: "Kettlebell Swings", category: null, equipment: ["Kettlebell"], bodyweight: "Squat Jumps" },
    { id: "3", name: "Squat Jumps", category: null, equipment: [], bodyweight: null },
    { id: "4", name: "Kettlebell Goblet Squat", category: null, equipment: ["Kettlebell"], bodyweight: null },
  ];
  const names = (q: string) => rankExercises(lib, q).map((e) => e.name);

  it("lists kettlebell moves first", () => {
    expect(names("")).toEqual(["Kettlebell Goblet Squat", "Kettlebell Swings", "Burpees", "Squat Jumps"]);
    expect(names("squat")).toEqual(["Kettlebell Goblet Squat", "Squat Jumps"]);
  });

  it("matches every word, in any order", () => {
    expect(names("swing kettle")).toEqual(["Kettlebell Swings"]);
    expect(names("burp")).toEqual(["Burpees"]);
    expect(names("rope")).toEqual([]);
  });
});
