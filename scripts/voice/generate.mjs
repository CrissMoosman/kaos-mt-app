// Makes the timer's spoken cues (apps/web/public/voice/*.wav) with the Kokoro
// text-to-speech model (hexgrad/Kokoro-82M, Apache-2.0, run through kokoro-js).
//
// kokoro-js isn't a dependency of the app: install it in a scratch folder,
//   mkdir /tmp/kokoro && cd /tmp/kokoro && npm init -y && npm install kokoro-js@1.2.1
// then, from the repo root,
//   node scripts/voice/generate.mjs /tmp/kokoro am_michael
// The first run downloads the model (about 90 MB) from Hugging Face.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [pkgDir, ...voices] = process.argv.slice(2);
const outDir = join(dirname(fileURLToPath(import.meta.url)), "../../apps/web/public/voice");
if (!pkgDir || voices.length !== 1) {
  console.error("usage: node scripts/voice/generate.mjs <dir with kokoro-js installed> <voice, e.g. am_michael>");
  process.exit(1);
}
const { KokoroTTS } = await import(pathToFileURL(join(pkgDir, "node_modules/kokoro-js/dist/kokoro.js")).href);

const PHRASES = {
  "3": "Three!",
  "2": "Two!",
  "1": "One!",
  work: "Work!",
  halfway: "Halfway there!",
  "10s": "Ten seconds!",
};
const PITCH = 0.92; // play 8% slower: about 1.4 semitones deeper
const SPEED = 1.1; // speak a little faster to make up for it

const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "q8", device: "cpu" });
console.log("male voices:", Object.keys(tts.voices).filter((v) => v.startsWith("am_") || v.startsWith("bm_")).join(" "));

function shape(samples, rate) {
  // Trim leading/trailing silence, keeping a few ms so the start isn't clipped.
  const peak = samples.reduce((m, s) => Math.max(m, Math.abs(s)), 0);
  const gate = peak * 0.02;
  let a = samples.findIndex((s) => Math.abs(s) > gate);
  let b = samples.length - 1;
  while (b > a && Math.abs(samples[b]) <= gate) b--;
  a = Math.max(0, a - Math.round(rate * 0.005));
  b = Math.min(samples.length - 1, b + Math.round(rate * 0.04));
  const cut = samples.subarray(a, b + 1);
  // Lower the pitch by resampling (linear).
  const n = Math.floor(cut.length / PITCH);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * PITCH;
    const j = Math.floor(x);
    const f = x - j;
    out[i] = cut[j] * (1 - f) + (cut[j + 1] ?? cut[j]) * f;
  }
  // Fade the last 15 ms, normalise the peak to -1 dBFS.
  const fade = Math.round(rate * 0.015);
  for (let i = 0; i < fade; i++) out[n - 1 - i] *= i / fade;
  const p2 = out.reduce((m, s) => Math.max(m, Math.abs(s)), 0) || 1;
  const g = 0.89 / p2;
  for (let i = 0; i < n; i++) out[i] *= g;
  return out;
}

function wav(samples, rate) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), 44 + i * 2));
  return buf;
}

for (const voice of voices) {
  for (const [key, text] of Object.entries(PHRASES)) {
    const audio = await tts.generate(text, { voice, speed: SPEED });
    const out = shape(audio.audio, audio.sampling_rate);
    writeFileSync(join(outDir, `${key}.wav`), wav(out, audio.sampling_rate));
    console.log(voice, key, (out.length / audio.sampling_rate).toFixed(2) + "s");
  }
}
