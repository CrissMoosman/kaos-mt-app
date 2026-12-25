import { describe, expect, it } from "vitest";
import { checkDraft, copyWeek, doneDays, endOf, nextStart, programStatus, sortPrograms, statusLabel } from "../lib/programs";

describe("program dates", () => {
  it("runs four weeks from the start date and starts the next Monday by default", () => {
    expect(endOf("2026-12-28", 4)).toBe("2027-01-24");
    expect(nextStart("2026-12-25")).toBe("2026-12-28"); // a Friday
    expect(nextStart("2026-12-28")).toBe("2026-12-28"); // a Monday
  });

  it("says whether a program is upcoming, running (and which week) or finished", () => {
    const p = { starts_on: "2026-12-28", ends_on: "2027-01-24" };
    expect(statusLabel(programStatus(p, "2026-12-27"))).toBe("Starts tomorrow");
    expect(statusLabel(programStatus(p, "2026-12-20"))).toBe("Starts in 8 days");
    expect(programStatus(p, "2026-12-28")).toEqual({ kind: "running", week: 1, day: 0 });
    expect(programStatus(p, "2027-01-04")).toEqual({ kind: "running", week: 2, day: 7 });
    expect(programStatus(p, "2027-01-24")).toEqual({ kind: "running", week: 4, day: 27 });
    expect(programStatus(p, "2027-01-25")).toEqual({ kind: "finished" });
  });

  it("lists running programs first, then upcoming, then finished (newest first)", () => {
    const list = [
      { name: "Old", starts_on: "2026-10-05", ends_on: "2026-11-01" },
      { name: "Later", starts_on: "2027-02-01", ends_on: "2027-02-28" },
      { name: "Older", starts_on: "2026-09-07", ends_on: "2026-10-04" },
      { name: "Now", starts_on: "2026-12-14", ends_on: "2027-01-10" },
      { name: "Soon", starts_on: "2027-01-11", ends_on: "2027-02-07" },
    ];
    expect(sortPrograms(list, "2026-12-25").map((p) => p.name)).toEqual(["Now", "Soon", "Later", "Old", "Older"]);
  });
});

describe("program schedule", () => {
  it("copies one week over another and leaves the other weeks alone", () => {
    const days = [
      { day: 0, workout_id: "a", note: "" },
      { day: 2, workout_id: null, note: "Run 3 miles" },
      { day: 8, workout_id: "b", note: "" },
      { day: 15, workout_id: "c", note: "" },
    ];
    expect(copyWeek(days, 0, 1)).toEqual([
      { day: 0, workout_id: "a", note: "" },
      { day: 2, workout_id: null, note: "Run 3 miles" },
      { day: 7, workout_id: "a", note: "" },
      { day: 9, workout_id: null, note: "Run 3 miles" },
      { day: 15, workout_id: "c", note: "" },
    ]);
  });

  it("needs a name and a start date", () => {
    const draft = { id: null, name: " ", description: "", starts_on: "2026-12-28", weeks: 4, days: [], members: [], invites: [] };
    expect(checkDraft(draft)).toBe("Give the program a name.");
    expect(checkDraft({ ...draft, name: "Fight camp", starts_on: "" })).toBe("Pick a start date.");
    expect(checkDraft({ ...draft, name: "Fight camp" })).toBeNull();
  });
});

describe("member program progress", () => {
  const p = {
    starts_on: "2026-12-28",
    ends_on: "2027-01-24",
    days: [
      { day: 0, workout_id: "a" },
      { day: 2, workout_id: "b" },
      { day: 7, workout_id: "a" },
      { day: 9, workout_id: "b" },
    ],
  };

  it("ticks off the day each finished workout belongs to, late or early", () => {
    // Monday's workout done a day late, Wednesday's a day early.
    const done = doneDays(p, [
      { workout_id: "a", on: "2026-12-29" },
      { workout_id: "b", on: "2026-12-29" },
    ]);
    expect([...done].sort()).toEqual([0, 2]);
  });

  it("leaves a skipped week skipped and ignores workouts outside the program", () => {
    const done = doneDays(p, [
      { workout_id: "a", on: "2026-12-20" },
      { workout_id: "a", on: "2027-01-04" },
      { workout_id: "a", on: "2027-01-05" },
    ]);
    // Week 2's Monday is done; the second "a" that week has no day left to tick.
    expect([...done]).toEqual([7]);
  });
});
