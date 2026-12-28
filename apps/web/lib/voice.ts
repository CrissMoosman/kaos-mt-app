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
const DEEP_PITCH = 0.7;
const STORAGE_KEY = "kaos.voice";

let lead = DEFAULT_LEAD_MS;
let ready = false;
let armed = false;
let voice: SpeechSynthesisVoice | null = null;
let enabledOverride: boolean | null = null;

function synth(): SpeechSynthesis | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  return window.speechSynthesis;
}

/**
 * Male English voices by first name, best first, across the voices phones,
 * Macs, Windows and Chrome ship with. Novelty voices (Fred, Ralph, Zarvox…)
 * are left out on purpose.
 */
const MALE_NAMES = [
  "andrew", "brian", "guy", "christopher", "eric", "roger", "steffan", "davis", "ryan", "thomas",
  "aaron", "arthur", "daniel", "alex", "evan", "nathan", "reed", "gordon", "oliver", "tom", "rishi", "lee",
  "david", "mark", "james", "george",
];
/** Android names its Google voices by code; these codes are the male ones. */
const ANDROID_MALE = ["-x-iom", "-x-tpd", "-x-iol", "-x-rjs", "-x-gbd", "-x-gbg"];

function voiceScore(v: SpeechSynthesisVoice): number {
  const name = v.name.toLowerCase();
  const first = name.replace(/^(microsoft|google|apple)\s+/, "").split(/[\s(]/)[0] ?? "";
  let score = -1;
  const at = MALE_NAMES.indexOf(first);
  if (at >= 0) score = 100 - at;
  else if (/\bmale\b/.test(name) && !name.includes("female")) score = 70;
  else if (ANDROID_MALE.some((code) => name.includes(code))) score = 70;
  if (score < 0) return -1;
  // Voices on the device start speaking sooner and more steadily than online ones.
  if (v.localService) score += 50;
  if (v.lang.toLowerCase().replace("_", "-") === "en-us") score += 5;
  return score;
}

function pickVoice() {
  const s = synth();
  if (!s) return;
  const english = s.getVoices().filter((v) => v.lang.toLowerCase().startsWith("en"));
  const male = english
    .map((v) => ({ v, score: voiceScore(v) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score)[0]?.v;
  voice =
    male ??
    english.find((v) => v.lang.toLowerCase().replace("_", "-") === "en-us" && v.localService) ??
    english[0] ??
    null;
}

/** The voice this device will use, for showing on screen. */
export function voiceName(): string | null {
  if (!voice) pickVoice();
  return voice?.name ?? null;
}

function utter(text: string, volume: number) {
  const s = synth();
  if (!s) return;
  const u = new SpeechSynthesisUtterance(text);
  if (voice) u.voice = voice;
  u.lang = voice?.lang ?? "en-US";
  // A lower pitch gives a deeper voice; engines that can't change pitch ignore it.
  u.pitch = DEEP_PITCH;
  u.rate = 1.05;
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

/** Voice on or off for this TV or phone; on unless someone turned it off here. */
export function isVoiceEnabled(): boolean {
  if (typeof window === "undefined") return true;
  if (enabledOverride !== null) return enabledOverride;
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

/** Remembers the choice on this device. Call from a tap or key press so speech can start. */
export function setVoiceEnabled(on: boolean) {
  try {
    window.localStorage.setItem(STORAGE_KEY, on ? "on" : "off");
  } catch {
    // Private mode: the choice lasts until the page reloads.
  }
  enabledOverride = on;
  if (on) armVoice();
  else synth()?.cancel();
}

/** How early to ask for speech so it's heard on time. */
export function voiceLeadMs(): number {
  return lead;
}

export function speak(phrase: VoicePhrase) {
  if (!ready || !isVoiceEnabled()) return;
  utter(phrase, 1);
}
