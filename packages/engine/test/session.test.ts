import { describe, expect, it } from "vitest";
import {
  EXAMPLE_WORKOUT_TEXT,
  apply,
  compile,
  cueSchedule,
  cuesBetween,
  effectiveTimeline,
  liveTimeline,
  newSession,
  parseWorkoutText,
  position,
  type Command,
  type SessionState,
  type Timeline,
} from "../src";

const MIN = 60_000;
const T0 = 1_700_000_000_000; // arbitrary wall-clock start
const base = compile(parseWorkoutText(EXAMPLE_WORKOUT_TEXT).workout);

function run(state: SessionState, command: Command, now: number, timeline: Timeline = base) {
  const result = apply(timeline, state, command, now);
  expect(result.ok).toBe(true);
  return result.state;
}

const pos = (state: SessionState, now: number) =>
  position(liveTimeline(base, state), state, now);

describe("timing", () => {
  it("acceptance test 3: no drift; position is exact at any time", () => {
    const s = run(newSession(), { type: "start" }, T0);
    // 3:42 in: first Cardio block, last exercise, 18 s left.
    const p = pos(s, T0 + 3 * MIN + 42_000);
    expect(p.segment?.label).toBe("Punching Jacks");
    expect(p.segment?.index).toBe(3);
    expect(p.segmentRemainingMs).toBe(18_000);
    expect(p.totalRemainingMs).toBe(23 * MIN - (3 * MIN + 42_000));
    // 4:42 in: the first rest, 18 s left.
    expect(pos(s, T0 + 4 * MIN + 42_000).segment?.kind).toBe("rest");

    // An hour later the workout is simply done, never "early" or "late".
    expect(pos(s, T0 + 60 * MIN).done).toBe(true);
  });

  it("reports time left in the block, excluding the rest after it", () => {
    const s = run(newSession(), { type: "start" }, T0);
    const p = pos(s, T0 + 30_000);
    expect(p.blockRemainingMs).toBe(4 * MIN - 30_000);
  });
});

describe("acceptance test 5: pause and resume", () => {
  it("loses or gains no time over a 2-minute pause", () => {
    let s = run(newSession(), { type: "start" }, T0);
    s = run(s, { type: "pause" }, T0 + 100_000);
    expect(pos(s, T0 + 200_000).elapsedMs).toBe(100_000); // frozen while paused
    s = run(s, { type: "resume" }, T0 + 220_000);
    expect(pos(s, T0 + 230_000).elapsedMs).toBe(110_000);
    expect(pos(s, T0 + 23 * MIN + 120_000 - 1).done).toBe(false);
    expect(pos(s, T0 + 23 * MIN + 120_000).done).toBe(true);
  });
});

describe("acceptance test 6: extend during rest", () => {
  it("+30 s during rest moves every later segment by 30 s", () => {
    let s = run(newSession(), { type: "start" }, T0);
    const now = T0 + 4 * MIN + 20_000; // inside the first rest (4:00–5:00)
    expect(pos(s, now).segment?.kind).toBe("rest");
    s = run(s, { type: "extend", sec: 30 }, now);

    const eff = effectiveTimeline(base, s.extensions);
    expect(eff.totalMs).toBe(base.totalMs + 30_000);
    const restIndex = pos(s, now).segment!.index;
    for (const seg of eff.segments) {
      const original = base.segments[seg.index]!;
      expect(seg.startMs).toBe(seg.index > restIndex ? original.startMs + 30_000 : original.startMs);
    }
    expect(pos(s, now).segmentRemainingMs).toBe(70_000);
  });
});

describe("acceptance test 7: double tap", () => {
  it("two phones pressing Next together skip exactly one segment", () => {
    const started = run(newSession(), { type: "start" }, T0);
    const now = T0 + 10_000;
    const seenSeq = started.seq; // both phones last saw this

    const first = apply(base, started, { type: "next" }, now, seenSeq);
    expect(first.ok).toBe(true);
    const second = apply(base, first.state, { type: "next" }, now, seenSeq);
    expect(second.ok).toBe(false);
    expect(second.ok === false && second.reason).toBe("stale");

    expect(pos(second.state, now).segment?.index).toBe(1);
    expect(pos(second.state, now).segmentElapsedMs).toBe(0);
  });
});

describe("skip controls", () => {
  it("previous restarts the current segment, or goes back one within 3 s", () => {
    let s = run(newSession(), { type: "start" }, T0);
    s = run(s, { type: "previous" }, T0 + 75_000); // 15 s into segment 1
    expect(pos(s, T0 + 75_000).segment?.index).toBe(1);
    expect(pos(s, T0 + 75_000).segmentElapsedMs).toBe(0);
    s = run(s, { type: "previous" }, T0 + 76_000); // 1 s in → back to segment 0
    expect(pos(s, T0 + 76_000).segment?.index).toBe(0);
  });

  it("restart block goes to the block's first exercise", () => {
    let s = run(newSession(), { type: "start" }, T0);
    const now = T0 + 6 * MIN + 10_000; // Core block, 4th interval
    s = run(s, { type: "restartBlock" }, now);
    const p = pos(s, now);
    expect(p.segment?.blockIndex).toBe(1);
    expect(p.segment?.exerciseIndex).toBe(0);
    expect(p.segment?.round).toBe(1);
  });

  it("next past the last segment finishes the workout", () => {
    let s = run(newSession(), { type: "start" }, T0);
    const now = T0 + 22 * MIN + 45_000;
    s = run(s, { type: "next" }, now);
    expect(pos(s, now).done).toBe(true);
  });

  it("rejects commands that make no sense in the current state", () => {
    const lobby = newSession();
    expect(apply(base, lobby, { type: "pause" }, T0).ok).toBe(false);
    expect(apply(base, lobby, { type: "next" }, T0).ok).toBe(false);
  });
});

describe("audio cues", () => {
  const cues = cueSchedule(base);

  it("plays every cue exactly once across back-to-back frames", () => {
    let fired = 0;
    let last = -1;
    for (let t = 0; t <= base.totalMs + 1000; t += 16) {
      fired += cuesBetween(cues, last, t).length;
      last = t;
    }
    expect(fired).toBe(cues.length);
  });

  it("rings a bell for each block, beeps between exercises, double bell for rest", () => {
    expect(cues.filter((c) => c.kind === "bell")).toHaveLength(6);
    expect(cues.filter((c) => c.kind === "doubleBell")).toHaveLength(5);
    expect(cues.filter((c) => c.kind === "beep")).toHaveLength(24 - 6);
    expect(cues.at(-1)).toEqual({ atMs: 23 * MIN, kind: "tripleBell" });
  });

  it("gives the 10-second warning only on intervals of 30 s or more", () => {
    const warnings = cues.filter((c) => c.kind === "warning").map((c) => c.atMs);
    expect(warnings).toContain(50_000); // first 60 s interval
    expect(warnings).toHaveLength(12 + 5 + 12); // 12 cardio, 5 rests, 12 core (30 s)
  });
});

describe("add rest", () => {
  it("during work: rests once the exercise ends, and everything after moves", () => {
    let s = run(newSession(), { type: "start" }, T0);
    const now = T0 + 20_000; // first exercise, 40 s left
    s = run(s, { type: "insertRest", sec: 30 }, now);

    expect(pos(s, now).segment?.label).toBe("Punching Jacks"); // still on the exercise
    expect(pos(s, now).next?.kind).toBe("rest");
    const rest = pos(s, T0 + 60_000 + 5_000);
    expect(rest.segment?.kind).toBe("rest");
    expect(rest.segment?.inserted).toBe(true);
    expect(rest.segmentRemainingMs).toBe(25_000);
    // The second exercise now starts at 1:30 instead of 1:00.
    expect(pos(s, T0 + 90_000).segment?.exerciseIndex).toBe(1);
    expect(liveTimeline(base, s).totalMs).toBe(base.totalMs + 30_000);
  });

  it("during rest: makes that rest longer instead of adding another", () => {
    let s = run(newSession(), { type: "start" }, T0);
    const now = T0 + 4 * MIN + 20_000; // the first rest
    s = run(s, { type: "insertRest", sec: 30 }, now);
    expect(Object.keys(s.insertedRests ?? {})).toHaveLength(0);
    expect(pos(s, now).segmentRemainingMs).toBe(70_000);
  });

  it("+30 s on an added rest lengthens that rest, not the exercise before it", () => {
    let s = run(newSession(), { type: "start" }, T0);
    s = run(s, { type: "insertRest", sec: 30 }, T0 + 20_000);
    const inRest = T0 + 65_000;
    s = run(s, { type: "extend", sec: 30 }, inRest);
    expect(pos(s, inRest).segmentRemainingMs).toBe(55_000);
    expect(s.extensions).toEqual({});
    // And +30 s on a later exercise still finds the right one after renumbering.
    const second = T0 + 2 * MIN + 10_000;
    expect(pos(s, second).segment?.exerciseIndex).toBe(1);
    s = run(s, { type: "extend", sec: 30 }, second);
    expect(pos(s, second).segmentRemainingMs).toBe(50_000 + 30_000);
  });

  it("rejects silly lengths and works on sessions saved before added rests existed", () => {
    const started = run(newSession(), { type: "start" }, T0);
    expect(apply(base, started, { type: "insertRest", sec: 0 }, T0 + 1000).ok).toBe(false);
    expect(apply(base, started, { type: "insertRest", sec: 3600 }, T0 + 1000).ok).toBe(false);
    const { insertedRests: _, ...old } = started;
    const r = apply(base, old as SessionState, { type: "insertRest", sec: 60 }, T0 + 1000);
    expect(r.ok).toBe(true);
    expect(liveTimeline(base, r.state).totalMs).toBe(base.totalMs + 60_000);
  });
});
