import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Member workout history. A finished workout goes into an outbox in the
 * browser first, so it's never lost when the phone is offline; the outbox
 * is sent whenever the app is online. Each entry carries its own id, so a
 * retry never records it twice.
 */

export type PendingCompletion = {
  clientId: string;
  versionId: string;
  workoutName: string;
  startedAt: string;
  finishedAt: string;
  activeMs: number;
  completed: boolean;
  noKettlebell: boolean;
};

export type CompletionRow = {
  id: string;
  workout_name: string;
  started_at: string;
  finished_at: string;
  active_ms: number;
  total_ms: number;
  completed: boolean;
  no_kettlebell: boolean;
};

const OUTBOX_KEY = "kaos.member.outbox";

/** Storage the outbox lives in; window.localStorage in the browser. */
export type KeyValue = Pick<Storage, "getItem" | "setItem">;

const store = (): KeyValue | null => (typeof window === "undefined" ? null : window.localStorage);

export function readOutbox(kv: KeyValue | null = store()): PendingCompletion[] {
  try {
    const raw = kv?.getItem(OUTBOX_KEY);
    const list = raw ? (JSON.parse(raw) as PendingCompletion[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeOutbox(list: PendingCompletion[], kv: KeyValue | null = store()) {
  try {
    kv?.setItem(OUTBOX_KEY, JSON.stringify(list));
  } catch {
    // Storage full: nothing more we can do offline.
  }
}

export function queueCompletion(c: PendingCompletion, kv: KeyValue | null = store()) {
  const list = readOutbox(kv).filter((x) => x.clientId !== c.clientId);
  list.push(c);
  writeOutbox(list, kv);
}

export type FlushResult = { sent: number; left: number; dropped: number };

/**
 * Sends everything in the outbox. Entries the server refuses for good (a
 * workout the member can no longer reach, a record that doesn't add up) are
 * dropped; network failures stay for next time.
 */
export async function flushOutbox(db: SupabaseClient, kv: KeyValue | null = store()): Promise<FlushResult> {
  const list = readOutbox(kv);
  const left: PendingCompletion[] = [];
  let sent = 0;
  let dropped = 0;
  for (const c of list) {
    try {
      const { error } = await db.rpc("record_completion", {
        p_client_id: c.clientId,
        p_version_id: c.versionId,
        p_started_at: c.startedAt,
        p_finished_at: c.finishedAt,
        p_active_ms: Math.round(c.activeMs),
        p_completed: c.completed,
        p_no_kettlebell: c.noKettlebell,
      });
      if (!error) sent++;
      else if (isPermanent(error)) dropped++;
      else left.push(c);
    } catch {
      left.push(c);
    }
  }
  // Something else may have queued meanwhile: keep it.
  const known = new Set(list.map((c) => c.clientId));
  writeOutbox([...left, ...readOutbox(kv).filter((c) => !known.has(c.clientId))], kv);
  return { sent, left: left.length, dropped };
}

function isPermanent(error: { code?: string; message?: string }): boolean {
  // 42501: no access to that workout; 22023: the record doesn't add up.
  return error.code === "42501" || error.code === "22023";
}

// ---------------------------------------------------------------------------
// This week and streak
// ---------------------------------------------------------------------------

/** Local midnight at the start of the week (Monday) containing `now`. */
export function startOfWeek(now: Date): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const back = (d.getDay() + 6) % 7; // Monday = 0
  d.setDate(d.getDate() - back);
  return d;
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export type HistorySummary = {
  minutesThisWeek: number;
  workoutsThisWeek: number;
  /** Days in a row with a workout, ending today, or yesterday if none yet today. */
  streakDays: number;
  trainedToday: boolean;
};

export function summarizeHistory(rows: Pick<CompletionRow, "finished_at" | "active_ms">[], now = new Date()): HistorySummary {
  const weekStart = startOfWeek(now).getTime();
  let minutes = 0;
  let count = 0;
  const days = new Set<string>();
  for (const r of rows) {
    const t = new Date(r.finished_at);
    days.add(dayKey(t));
    if (t.getTime() >= weekStart && t.getTime() <= now.getTime()) {
      minutes += r.active_ms / 60000;
      count++;
    }
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const trainedToday = days.has(dayKey(today));
  const cursor = new Date(today);
  if (!trainedToday) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  while (days.has(dayKey(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return { minutesThisWeek: Math.round(minutes), workoutsThisWeek: count, streakDays: streak, trainedToday };
}
