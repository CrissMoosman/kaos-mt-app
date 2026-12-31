import { describe, expect, it } from "vitest";
import { manualCompletionTimes } from "../lib/programs";

describe("ticking a program day off by hand", () => {
  it("counts as one full run finishing at midday that day", () => {
    const t = manualCompletionTimes("2026-12-29", 23 * 60_000, new Date("2027-01-02T09:00:00"));
    expect(new Date(t.finishedAt).getTime()).toBe(new Date("2026-12-29T12:00:00").getTime());
    expect(t.activeMs).toBe(23 * 60_000);
    expect(Date.parse(t.finishedAt) - Date.parse(t.startedAt)).toBe(t.activeMs);
  });

  it("never finishes in the future when it's today before midday", () => {
    const now = new Date("2026-12-31T08:15:00");
    const t = manualCompletionTimes("2026-12-31", 20 * 60_000, now);
    expect(t.finishedAt).toBe(now.toISOString());
  });
});
