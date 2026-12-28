import type { VoicePhrase } from "@kaos/engine";

/**
 * Spoken cues through the browser's own speech (Web Speech API), so there are
 * no sound files to load. Speech starts a little after it's asked for, so we
 * time how long that takes on this device and ask that much early, which keeps
 * "3, 2, 1, Work" on the clock. Until the device has spoken once we don't
 * trust it, and the players keep their beeps instead.
 */

/** First guess at how long speech takes to start, before we've measured. */
const DEFAULT_LEAD_MS = 150;
const MAX_LEAD_MS = 600;

let lead = DEFAULT_LEAD_MS;
let ready = false;
let armed = false;
let voice: SpeechSynthesisVoice | null = null;

function synth(): SpeechSynthesis | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  return window.speechSynthesis;
}

function pickVoice() {
  const s = synth();
  if (!s) return;
  const voices = s.getVoices().filter((v) => v.lang.toLowerCase().startsWith("en"));
  voice =
    voices.find((v) => v.lang.toLowerCase() === "en-us" && v.localService) ??
    voices.find((v) => v.lang.toLowerCase() === "en-us") ??
    voices[0] ??
    null;
}

function utter(text: string, volume: number) {
  const s = synth();
  if (!s) return;
  const u = new SpeechSynthesisUtterance(text);
  if (voice) u.voice = voice;
  u.lang = voice?.lang ?? "en-US";
  u.rate = 1.1;
  u.volume = volume;
  const askedAt = performance.now();
  u.onstart = () => {
    ready = true;
    const took = performance.now() - askedAt;
    // Smooth the measurement so one slow start doesn't throw the timing off.
    lead = Math.min(MAX_LEAD_MS, Math.max(0, lead * 0.6 + took * 0.4));
  };
  // A queued phrase would land late; the newest cue always wins.
  s.cancel();
  s.speak(u);
}

/**
 * Call from a key press or click (phones and some TVs only allow speech that
 * starts from one). Speaks a silent word to unlock speech and time it.
 */
export function armVoice() {
  const s = synth();
  if (!s) return;
  if (!armed) {
    armed = true;
    pickVoice();
    s.addEventListener?.("voiceschanged", pickVoice);
  }
  if (!ready) utter("ready", 0.01);
}

/** True once this device has actually spoken, so voice can replace the beeps. */
export function isVoiceReady(): boolean {
  return ready;
}

/** How early to ask for speech so it's heard on time. */
export function voiceLeadMs(): number {
  return lead;
}

export function speak(phrase: VoicePhrase) {
  if (!ready) return;
  utter(phrase, 1);
}
