import type { CueKind } from "@kaos/engine";
import { loadVoice } from "./voice";

/**
 * Bells and beeps synthesised with the Web Audio API, so there are no sound
 * files to load. Browsers (including the LG TV's) only allow sound after a
 * user action, so the TV asks for "OK" once before class to arm it.
 */

type AudioContextCtor = typeof AudioContext;

let ctx: AudioContext | null = null;

function getCtor(): AudioContextCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/** Call from a key press or click. Returns whether sound is now available. */
export function armAudio(): boolean {
  const Ctor = getCtor();
  if (!Ctor) return false;
  if (!ctx) ctx = new Ctor();
  if (ctx.state === "suspended") void ctx.resume();
  loadVoice(ctx);
  // A near-silent blip confirms the context really started on picky browsers.
  tone(ctx.currentTime, 440, 0.03, 0.001);
  return true;
}

export function isAudioArmed(): boolean {
  return ctx !== null && ctx.state === "running";
}

function tone(at: number, freq: number, dur: number, gain: number, type: OscillatorType = "sine") {
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  amp.gain.setValueAtTime(0.0001, at);
  amp.gain.exponentialRampToValueAtTime(gain, at + 0.01);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(amp).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + dur + 0.05);
}

/** A boxing-bell-like strike: a few inharmonic partials with a long decay. */
function bell(at: number) {
  const base = 620;
  const partials: Array<[number, number, number]> = [
    [1, 0.5, 1.8],
    [2.32, 0.28, 1.4],
    [4.25, 0.16, 0.9],
    [6.8, 0.08, 0.5],
  ];
  for (const [ratio, gain, dur] of partials) tone(at, base * ratio, dur, gain);
}

/** Plays a cue `delaySec` from now (0 = immediately). */
export function playCue(kind: CueKind, delaySec = 0) {
  if (!ctx || ctx.state !== "running") return;
  const at = ctx.currentTime + Math.max(0, delaySec) + 0.01;
  switch (kind) {
    case "tick":
      tone(at, 1000, 0.12, 0.5, "square");
      break;
    case "beep":
      tone(at, 1320, 0.35, 0.6, "square");
      break;
    case "warning":
      tone(at, 660, 0.18, 0.45, "triangle");
      tone(at + 0.22, 660, 0.18, 0.45, "triangle");
      break;
    case "bell":
      bell(at);
      break;
    case "doubleBell":
      bell(at);
      bell(at + 0.45);
      break;
    case "tripleBell":
      bell(at);
      bell(at + 0.45);
      bell(at + 0.9);
      break;
  }
}
