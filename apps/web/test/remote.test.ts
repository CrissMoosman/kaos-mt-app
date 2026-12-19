import { describe, expect, it } from "vitest";
import { summarizeTvs } from "../lib/tvStatus";
import type { DisplayRow } from "../lib/db";

const NOW = Date.parse("2026-12-19T18:00:00Z");
const seen = (secAgo: number) => new Date(NOW - secAgo * 1000).toISOString();
const tv = (name: string, patch: Partial<DisplayRow> = {}): DisplayRow => ({
  id: name,
  room_id: "room",
  name,
  paired_at: seen(3600),
  plays_audio: false,
  last_seen_at: seen(5),
  audio_armed: false,
  ...patch,
});

describe("TV status on the phone remote", () => {
  it("says when no TV is paired or none is on", () => {
    expect(summarizeTvs([], NOW)).toEqual({ tone: "bad", text: "No TV paired to this room" });
    expect(summarizeTvs([tv("Front", { last_seen_at: seen(120) })], NOW).tone).toBe("bad");
    expect(summarizeTvs([tv("Front", { last_seen_at: null })], NOW).text).toBe("TV is off or offline");
  });

  it("is happy when every TV is on and the sound TV is armed", () => {
    const r = summarizeTvs([tv("Front", { plays_audio: true, audio_armed: true }), tv("Back")], NOW);
    expect(r).toEqual({ tone: "ok", text: "2 of 2 TVs on · sound on" });
  });

  it("warns when the sound TV isn't armed or is off", () => {
    expect(summarizeTvs([tv("Front", { plays_audio: true })], NOW).text).toBe("TV on · sound off: press OK on Front’s remote");
    const off = summarizeTvs([tv("Front", { plays_audio: true, audio_armed: true, last_seen_at: seen(60) }), tv("Back")], NOW);
    expect(off).toEqual({ tone: "warn", text: "1 of 2 TVs on · sound TV (Front) is off" });
  });
});
