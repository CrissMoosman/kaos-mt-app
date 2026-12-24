import { describe, expect, it } from "vitest";
import { addDays, groupByCategory, mondayOf } from "../lib/library";

describe("library dates", () => {
  it("adds days across months and years", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
  });

  it("finds the Monday that starts the week", () => {
    expect(mondayOf("2026-12-24")).toBe("2026-12-21"); // Thursday
    expect(mondayOf("2026-12-21")).toBe("2026-12-21"); // Monday
    expect(mondayOf("2026-12-27")).toBe("2026-12-21"); // Sunday
    expect(mondayOf("2027-01-01")).toBe("2026-12-28"); // across the year
  });
});

describe("grouping the library by category", () => {
  const cats = [
    { id: "kb", name: "Kettlebell" },
    { id: "bw", name: "Bodyweight" },
    { id: "empty", name: "Empty" },
  ];
  const w = (id: string) => ({ id: `v-${id}`, workout_id: id });

  it("keeps the categories' order, leaves out empty ones, and puts the rest last", () => {
    const sections = groupByCategory([w("a"), w("b"), w("c"), w("d")], cats, { a: "bw", b: "kb", d: "bw" });
    expect(sections.map((s) => [s.name, s.items.map((i) => i.workout_id)])).toEqual([
      ["Kettlebell", ["b"]],
      ["Bodyweight", ["a", "d"]],
      ["More workouts", ["c"]],
    ]);
  });

  it("treats a removed category as none", () => {
    const sections = groupByCategory([w("a")], cats, { a: "gone" });
    expect(sections).toEqual([{ id: null, name: "More workouts", items: [w("a")] }]);
  });

  it("calls everything 'All workouts' when the gym has no categories", () => {
    expect(groupByCategory([w("a")], [], {})[0]?.name).toBe("All workouts");
  });
});
