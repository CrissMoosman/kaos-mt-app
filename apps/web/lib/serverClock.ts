"use client";

import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Every screen counts down on the database's clock, not its own, so two TVs
 * and a phone show the same second. We ask the server for its time a few
 * times and keep the answer with the shortest round trip, where the guess
 * "the server answered halfway through" is most accurate.
 */
export type ServerClock = {
  now: () => number;
  /** Server time minus this device's time, in ms. */
  offsetMs: number;
  /** Round trip of the best sample, in ms: the offset is good to about half this. */
  rttMs: number;
};

export async function syncServerClock(db: SupabaseClient, samples = 6): Promise<ServerClock> {
  let best: { offset: number; rtt: number } | null = null;
  for (let i = 0; i < samples; i++) {
    const sent = Date.now();
    const sentPerf = performance.now();
    const { data, error } = await db.rpc("server_now");
    const rtt = performance.now() - sentPerf;
    if (error || typeof data !== "number") continue;
    const offset = data - (sent + rtt / 2);
    if (!best || rtt < best.rtt) best = { offset, rtt };
  }
  const offsetMs = best?.offset ?? 0;
  return { now: () => Date.now() + offsetMs, offsetMs, rttMs: best?.rtt ?? NaN };
}
