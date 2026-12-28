import { describe, expect, it } from "vitest";
import { EXAMPLE_WORKOUT_TEXT, compile, formatClock, parseWorkoutText, voiceBetween, voiceSchedule } from "../src";

const timeline = compile(parseWorkoutText(EXAMPLE_WORKOUT_TEXT).workout, { prepSec: 10 });
const voice = voiceSchedule(timeline);
const at = (ms: number) => voice.filter((c) => c.atMs === ms).map((c) => c.phrase);
const work = timeline.segments.filter((s) => s.kind === "work");

describe("voice cues", () => {
  it("counts 3, 2, 1 with the prep clock and says Work on the first instant of the round", () => {
    const first = work[0];
    expect(first.startMs).toBe(10_000);
    expect(at(7_000)).toEqual(["3"]);
    expect(at(8_000)).toEqual(["2"]);
    expect(at(9_000)).toEqual(["1"]);
    expect(at(10_000)).toEqual(["Work"]);
    // The clock shows the number each count says, the moment it's spoken.
    for (const [ms, n] of [[7_000, "0:03"], [8_000, "0:02"], [9_000, "0:01"]] as const) {
      expect(formatClock(first.startMs - ms)).toBe(n);
    }
  });

  it("says Half way there, 10 seconds and 3, 2, 1 in every long round", () => {
    const long = work.filter((s) => s.durationMs >= 30_000);
    expect(long.length).toBeGreaterThan(0);
    for (const s of long) {
      const end = s.startMs + s.durationMs;
      expect(at(s.startMs + s.durationMs / 2)).toContain("Half way there");
      expect(at(end - 10_000)).toContain("10 seconds");
      expect(at(end - 3_000)).toContain("3");
      expect(at(end - 2_000)).toContain("2");
      expect(at(end - 1_000)).toContain("1");
    }
  });

  it("only says Work and Half way there for work, never during rest", () => {
    const rests = timeline.segments.filter((s) => s.kind === "rest");
    for (const r of rests) {
      const inside = voice.filter((c) => c.atMs >= r.startMs && c.atMs < r.startMs + r.durationMs);
      expect(inside.map((c) => c.phrase)).not.toContain("Work");
      expect(inside.map((c) => c.phrase)).not.toContain("Half way there");
    }
    expect(voice.filter((c) => c.phrase === "Work")).toHaveLength(work.length);
  });

  it("never stacks two phrases on the same moment", () => {
    const times = voice.map((c) => c.atMs);
    expect(new Set(times).size).toBe(times.length);
  });

  it("speaks every cue once across back-to-back frames", () => {
    let fired = 0;
    let last = -1;
    for (let t = 0; t <= timeline.totalMs + 1000; t += 16) {
      fired += voiceBetween(voice, last, t).length;
      last = t;
    }
    expect(fired).toBe(voice.length);
  });
});
