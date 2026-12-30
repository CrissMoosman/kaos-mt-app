import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXAMPLE_WORKOUT_TEXT, compile, parseWorkoutText, voiceSchedule } from "@kaos/engine";
import { VOICE_CLIPS } from "../lib/voice";

const publicDir = join(__dirname, "..", "public");

describe("voice clips", () => {
  it("has a short WAV clip for every phrase the timer says", () => {
    const timeline = compile(parseWorkoutText(EXAMPLE_WORKOUT_TEXT).workout, { prepSec: 10 });
    const said = new Set(voiceSchedule(timeline).map((c) => c.phrase));
    expect(said.size).toBe(6);
    for (const phrase of said) {
      const file = join(publicDir, VOICE_CLIPS[phrase]);
      expect(existsSync(file), phrase).toBe(true);
      const head = readFileSync(file);
      expect(head.toString("ascii", 0, 4)).toBe("RIFF");
      const seconds = head.readUInt32LE(40) / head.readUInt32LE(28);
      // Each must finish before the next cue a second later.
      expect(seconds, phrase).toBeLessThan(phrase.length > 2 ? 1.2 : 0.95);
    }
  });
});
