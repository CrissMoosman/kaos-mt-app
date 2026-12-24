import type { Block, BlockExercise, GlossaryEntry, Workout } from "./types";
import { KEY_HEADING, applyGlossary, parseKeyLine } from "./glossary";

/**
 * Paste import: reads workouts in the format coaches already write, e.g.
 *
 *   Cardio - 4 minutes
 *   0:00 - Punching Jacks
 *   1:00 - Boxing Pyramid
 *   Rest - 1 minute
 *
 * and turns them into blocks. Repeating patterns ("Halos, Swings, Halos,
 * Swings" at 30 s each) become one block of 2 exercises × 2 rounds.
 * Key lines such as "SDHP = Sumo deadlift high pull" explain abbreviations.
 */

export interface ParseOptions {
  name?: string;
  id?: string;
  /** The gym's abbreviations; the workout keeps the ones its names use. */
  glossary?: GlossaryEntry[];
}

export interface ParseResult {
  workout: Workout;
  warnings: string[];
}

const BLOCK_COLORS: Array<[RegExp, string]> = [
  [/warm/i, "#f2c94c"],
  [/cardio|conditioning/i, "#e5383b"],
  [/core|abs/i, "#2f80ed"],
  [/strength/i, "#9b51e0"],
  [/kettle|kb\b/i, "#f2994a"],
  [/bag|pad/i, "#eb5757"],
  [/shadow/i, "#27ae60"],
  [/bodyweight/i, "#f2994a"],
  [/cool/i, "#828282"],
  [/rest|recover/i, "#14b8a6"],
];
const DEFAULT_COLOR = "#e5383b";

export function blockColor(name: string): string {
  return BLOCK_COLORS.find(([re]) => re.test(name))?.[1] ?? DEFAULT_COLOR;
}

/** Best guess at equipment from an exercise name; coaches can correct it later. */
export function inferEquipment(name: string): string[] {
  if (/kettle\s*bell|\bkb\b/i.test(name)) return ["Kettlebell"];
  if (/dumb\s*bell|\bdb\b/i.test(name)) return ["Dumbbell"];
  if (/heavy bag|\bbag\b/i.test(name)) return ["Heavy bag"];
  if (/jump\s*rope|skipping/i.test(name)) return ["Jump rope"];
  return [];
}

const HEADER =
  /^(.+?)\s*(?:[-–—:(]|\s)\s*(\d+(?:\.\d+)?)\s*(minutes?|mins?|m|seconds?|secs?|s)\)?\.?$/i;
const EXERCISE = /^(\d{1,2}):(\d{2})\s*(?:[-–—:.)]\s*)?(.+)$/;

function cleanLine(raw: string): string {
  return raw
    .replace(/&#x?[0-9a-f]+;/gi, " ")
    .replace(/[\u2066-\u2069\u200b\ufeff]/g, "")
    .replace(/\*\*|__/g, "")
    .replace(/^\s*(?:#{1,6}|>|[-*•]\s)\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function toSeconds(value: string, unit: string): number {
  const n = Number(value);
  return Math.round(/^m/i.test(unit) ? n * 60 : n);
}

/** Smallest repeating period of a name list, or the full length if none. */
function period(names: string[]): number {
  const n = names.length;
  const key = names.map((s) => s.toLowerCase());
  for (let p = 1; p < n; p++) {
    if (n % p !== 0) continue;
    if (key.every((name, i) => name === key[i % p])) return p;
  }
  return n;
}

interface RawBlock {
  name: string;
  durationSec: number;
  line: number;
  entries: Array<{ startSec: number; name: string; line: number }>;
}

export function parseWorkoutText(text: string, options: ParseOptions = {}): ParseResult {
  const warnings: string[] = [];
  const raws: RawBlock[] = [];
  const key: GlossaryEntry[] = [];

  text.split(/\r?\n/).forEach((rawLine, i) => {
    const line = cleanLine(rawLine);
    const lineNo = i + 1;
    if (!line) return;

    const ex = EXERCISE.exec(line);
    if (ex) {
      const current = raws[raws.length - 1];
      if (!current) {
        warnings.push(`Line ${lineNo}: "${line}" has no block heading above it, so it was skipped.`);
        return;
      }
      current.entries.push({
        startSec: Number(ex[1]) * 60 + Number(ex[2]),
        name: ex[3]!.trim(),
        line: lineNo,
      });
      return;
    }

    if (KEY_HEADING.test(line)) return;
    const entry = parseKeyLine(line);
    if (entry) {
      key.push(entry);
      return;
    }

    const header = HEADER.exec(line);
    if (header) {
      raws.push({
        name: header[1]!.trim(),
        durationSec: toSeconds(header[2]!, header[3]!),
        line: lineNo,
        entries: [],
      });
      return;
    }

    warnings.push(`Line ${lineNo}: couldn't read "${line}", so it was skipped.`);
  });

  const blocks: Block[] = [];
  for (const raw of raws) {
    const isRest = /^(rest|recovery|break)\b/i.test(raw.name);

    if (isRest && raw.entries.length === 0) {
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type !== "rest" && prev.restAfterSec === undefined) {
        prev.restAfterSec = raw.durationSec;
      } else {
        blocks.push({
          id: `b${blocks.length + 1}`,
          type: "rest",
          name: "Rest",
          color: blockColor("rest"),
          exercises: [],
          workSec: raw.durationSec,
          rounds: 1,
        });
      }
      continue;
    }

    const base = {
      id: `b${blocks.length + 1}`,
      name: raw.name,
      color: blockColor(raw.name),
    };

    if (raw.entries.length === 0) {
      blocks.push({
        ...base,
        type: "continuous",
        exercises: [{ name: raw.name, equipment: inferEquipment(raw.name) }],
        workSec: raw.durationSec,
        rounds: 1,
      });
      continue;
    }

    const entries = [...raw.entries].sort((a, b) => a.startSec - b.startSec);
    if (entries[0]!.startSec !== 0) {
      warnings.push(`${raw.name} (line ${raw.line}) starts at ${fmt(entries[0]!.startSec)}, not 0:00.`);
    }
    const durations = entries.map((e, i) => (entries[i + 1]?.startSec ?? raw.durationSec) - e.startSec);
    const bad = durations.findIndex((d) => d <= 0);
    if (bad >= 0) {
      warnings.push(
        `${raw.name}: "${entries[bad]!.name}" (line ${entries[bad]!.line}) has no time left in the ${fmt(raw.durationSec)} block, so it was skipped.`,
      );
    }
    const kept = entries
      .map((e, i) => ({ ...e, sec: durations[i]! }))
      .filter((e) => e.sec > 0);
    if (kept.length === 0) continue;

    const allEqual = kept.every((e) => e.sec === kept[0]!.sec);
    const names = kept.map((e) => e.name);
    const p = allEqual ? period(names) : names.length;
    const exercises: BlockExercise[] = kept.slice(0, p).map((e) => ({
      name: e.name,
      equipment: inferEquipment(e.name),
      ...(allEqual ? {} : { workSec: e.sec }),
    }));

    blocks.push({
      ...base,
      type: "intervals",
      exercises,
      workSec: kept[0]!.sec,
      rounds: allEqual ? names.length / p : 1,
    });
  }

  if (blocks.length === 0) warnings.push("No blocks found. Start each block with a line like \"Cardio - 4 minutes\".");

  const workout: Workout = { id: options.id ?? "pasted", name: options.name ?? "Pasted workout", blocks };
  return { workout: applyGlossary(workout, options.glossary ?? [], key), warnings };
}

function fmt(sec: number): string {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}
