import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { newSession, type SessionState } from "@kaos/engine";
import {
  flushOutbox,
  queueCompletion,
  readOutbox,
  startOfWeek,
  summarizeHistory,
  type KeyValue,
  type PendingCompletion,
} from "../lib/history";
import { activeMs } from "../lib/solo";

// Thursday 17 Dec 2026, 18:00 local time; the week began Monday 14 Dec.
const NOW = new Date(2026, 11, 17, 18, 0);
const at = (day: number, hour = 7) => new Date(2026, 11, day, hour).toISOString();
const row = (day: number, min: number, hour = 7) => ({ finished_at: at(day, hour), active_ms: min * 60000 });

describe("history summary", () => {
  it("starts the week on Monday at local midnight", () => {
    expect(startOfWeek(NOW)).toEqual(new Date(2026, 11, 14));
    expect(startOfWeek(new Date(2026, 11, 20, 23))).toEqual(new Date(2026, 11, 14)); // Sunday
    expect(startOfWeek(new Date(2026, 11, 21, 0, 30))).toEqual(new Date(2026, 11, 21)); // next Monday
  });

  it("adds up this week's minutes and workouts only", () => {
    const s = summarizeHistory([row(17, 23), row(14, 20), row(13, 45)], NOW);
    expect(s).toMatchObject({ minutesThisWeek: 43, workoutsThisWeek: 2 });
  });

  it("counts a streak of days in a row, today or up to yesterday", () => {
    expect(summarizeHistory([row(17, 20), row(16, 20), row(15, 20), row(13, 20)], NOW)).toMatchObject({ streakDays: 3, trainedToday: true });
    // Nothing yet today: yesterday's streak still counts.
    expect(summarizeHistory([row(16, 20), row(15, 20)], NOW)).toMatchObject({ streakDays: 2, trainedToday: false });
    // Two workouts on one day count once.
    expect(summarizeHistory([row(17, 20, 7), row(17, 20, 17)], NOW).streakDays).toBe(1);
    // A missed day breaks it.
    expect(summarizeHistory([row(15, 20)], NOW).streakDays).toBe(0);
    expect(summarizeHistory([], NOW)).toEqual({ minutesThisWeek: 0, workoutsThisWeek: 0, streakDays: 0, trainedToday: false });
  });
});

function memory(): KeyValue {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

const pending = (clientId: string): PendingCompletion => ({
  clientId,
  versionId: "v1",
  workoutName: "Home 1",
  startedAt: at(17, 6),
  finishedAt: at(17, 7),
  activeMs: 23 * 60000,
  completed: true,
  noKettlebell: false,
});

/** A fake database whose record_completion answers from a script. */
function fakeDb(answer: (id: string) => "ok" | "offline" | "refused") {
  const calls: string[] = [];
  const db = {
    rpc: async (_fn: string, args: { p_client_id: string }) => {
      calls.push(args.p_client_id);
      const a = answer(args.p_client_id);
      if (a === "offline") throw new TypeError("Failed to fetch");
      return a === "ok" ? { data: {}, error: null } : { data: null, error: { code: "42501", message: "Workout not found" } };
    },
  } as unknown as SupabaseClient;
  return { db, calls };
}

describe("offline outbox", () => {
  it("keeps one entry per workout, however often it's queued", () => {
    const kv = memory();
    queueCompletion(pending("a"), kv);
    queueCompletion(pending("a"), kv);
    queueCompletion(pending("b"), kv);
    expect(readOutbox(kv).map((c) => c.clientId)).toEqual(["a", "b"]);
  });

  it("keeps entries while offline and sends them once back online", async () => {
    const kv = memory();
    queueCompletion(pending("a"), kv);
    queueCompletion(pending("b"), kv);
    let online = false;
    const { db, calls } = fakeDb(() => (online ? "ok" : "offline"));
    expect(await flushOutbox(db, kv)).toEqual({ sent: 0, left: 2, dropped: 0 });
    expect(readOutbox(kv)).toHaveLength(2);
    online = true;
    expect(await flushOutbox(db, kv)).toEqual({ sent: 2, left: 0, dropped: 0 });
    expect(readOutbox(kv)).toEqual([]);
    expect(calls).toEqual(["a", "b", "a", "b"]);
  });

  it("drops entries the server refuses for good, so they don't retry forever", async () => {
    const kv = memory();
    queueCompletion(pending("a"), kv);
    queueCompletion(pending("gone"), kv);
    const { db } = fakeDb((id) => (id === "gone" ? "refused" : "ok"));
    expect(await flushOutbox(db, kv)).toEqual({ sent: 1, left: 0, dropped: 1 });
    expect(readOutbox(kv)).toEqual([]);
  });

  it("survives a corrupted outbox", () => {
    const kv = memory();
    kv.setItem("kaos.member.outbox", "{not json");
    expect(readOutbox(kv)).toEqual([]);
  });
});

describe("active time", () => {
  const running = (patch: Partial<SessionState>): SessionState => ({ ...newSession(), status: "running", startedAt: 0, ...patch });

  it("leaves pauses out, including one still going", () => {
    expect(activeMs(running({ pausedTotalMs: 60_000 }), 600_000)).toBe(540_000);
    expect(activeMs(running({ status: "paused", pausedAt: 500_000 }), 600_000)).toBe(500_000);
    expect(activeMs(newSession(), 600_000)).toBe(0);
  });

  it("turns a sped-up preview back into real time", () => {
    expect(activeMs(running({}), 600_000, 10)).toBe(60_000);
  });
});
