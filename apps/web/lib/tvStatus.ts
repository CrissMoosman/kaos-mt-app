import type { DisplayRow } from "./db";

/** A TV reports in every 15 s; after this long without one it counts as off. */
export const TV_SILENT_AFTER_MS = 45_000;

export type TvSummary = { tone: "ok" | "warn" | "bad"; text: string };

/** One line about the room's TVs: are they on, and is the sound TV armed? */
export function summarizeTvs(displays: DisplayRow[], now: number): TvSummary {
  if (displays.length === 0) return { tone: "bad", text: "No TV paired to this room" };
  const on = (d: DisplayRow) => d.last_seen_at !== null && now - new Date(d.last_seen_at).getTime() < TV_SILENT_AFTER_MS;
  const sound = displays.find((d) => d.plays_audio) ?? null;
  const onCount = displays.filter(on).length;
  if (onCount === 0) return { tone: "bad", text: displays.length === 1 ? "TV is off or offline" : "TVs are off or offline" };
  const tvs = displays.length === 1 ? "TV on" : `${onCount} of ${displays.length} TVs on`;
  if (sound && !on(sound)) return { tone: "warn", text: `${tvs} · sound TV (${sound.name}) is off` };
  if (sound && !sound.audio_armed) return { tone: "warn", text: `${tvs} · sound off: press OK on ${sound.name}’s remote` };
  return { tone: onCount === displays.length ? "ok" : "warn", text: `${tvs} · sound on` };
}
