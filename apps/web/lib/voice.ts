import type { VoicePhrase } from "@kaos/engine";

/**
 * Spoken cues from recorded clips (public/voice/*.wav, a deep male voice
 * made with the Kokoro text-to-speech model, Apache-2.0), played through the
 * same Web Audio context as the bells. TV browsers such as LG's often have no
 * speech voice of their own, and clips can be scheduled to the millisecond,
 * so "3, 2, 1, Work" lands on the clock everywhere. Until the clips have
 * loaded the players keep their beeps instead.
 */

export const VOICE_CLIPS: Record<VoicePhrase, string> = {
  "3": "/voice/3.wav",
  "2": "/voice/2.wav",
  "1": "/voice/1.wav",
  Work: "/voice/work.wav",
  "Half way there": "/voice/halfway.wav",
  "10 seconds": "/voice/10s.wav",
};

/** How far ahead the players schedule clips; Web Audio then starts them on the exact moment. */
const LOOKAHEAD_MS = 120;
const STORAGE_KEY = "kaos.voice";

let ctx: AudioContext | null = null;
let buffers: Partial<Record<VoicePhrase, AudioBuffer>> = {};
let loading: Promise<void> | null = null;
let ready = false;
let enabledOverride: boolean | null = null;

/**
 * Loads the clips into the timer's audio context. Called when sound is armed
 * (from a key press or tap); safe to call again.
 */
export function loadVoice(audio: AudioContext) {
  ctx = audio;
  if (loading) return;
  loading = (async () => {
    const entries = await Promise.all(
      (Object.entries(VOICE_CLIPS) as Array<[VoicePhrase, string]>).map(async ([phrase, url]) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${url}: ${res.status}`);
        const data = await res.arrayBuffer();
        // The callback form works on older TV browsers that lack the promise form.
        const buffer = await new Promise<AudioBuffer>((resolve, reject) => audio.decodeAudioData(data, resolve, reject));
        return [phrase, buffer] as const;
      }),
    );
    buffers = Object.fromEntries(entries);
    ready = true;
  })().catch(() => {
    // No clips (offline before they loaded): the beeps carry on, and the next arm retries.
    loading = null;
  });
}

/** True once the clips have loaded, so voice can replace the beeps. */
export function isVoiceReady(): boolean {
  return ready && ctx !== null && ctx.state === "running";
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

/** Remembers the choice on this device. */
export function setVoiceEnabled(on: boolean) {
  try {
    window.localStorage.setItem(STORAGE_KEY, on ? "on" : "off");
  } catch {
    // Private mode: the choice lasts until the page reloads.
  }
  enabledOverride = on;
}

/** How far ahead of a cue the players should hand it to `speak`. */
export function voiceLeadMs(): number {
  return LOOKAHEAD_MS;
}

/** Plays a phrase `delaySec` from now, so it starts exactly on its moment. */
export function speak(phrase: VoicePhrase, delaySec = 0) {
  const buffer = buffers[phrase];
  if (!ctx || !buffer || !isVoiceEnabled()) return;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  source.start(ctx.currentTime + Math.max(0, delaySec));
}
