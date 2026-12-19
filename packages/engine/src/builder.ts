import type { Block, BlockExercise, Workout } from "./types";
import { blockColor } from "./parse";

/**
 * Pattern presets: a coach picks a shape, then types the exercise names.
 * Faster than adding rows one by one, especially on a phone.
 */
export interface BlockPreset {
  id: string;
  label: string;
  /** One-line description for the picker, e.g. "4:00 · 4 × 60 s". */
  hint: string;
  make: () => Omit<Block, "id">;
}

const slots = (n: number): BlockExercise[] => Array.from({ length: n }, () => ({ name: "" }));

export const BLOCK_PRESETS: BlockPreset[] = [
  {
    id: "four-by-60",
    label: "4 exercises × 60 s",
    hint: "4:00 · cardio or striking circuit",
    make: () => ({ type: "intervals", name: "Cardio", color: blockColor("Cardio"), exercises: slots(4), workSec: 60, rounds: 1, restAfterSec: 60 }),
  },
  {
    id: "ab-alternating",
    label: "A/B alternating × 2 rounds × 30 s",
    hint: "2:00 · two moves, back and forth",
    make: () => ({ type: "intervals", name: "Core", color: blockColor("Core"), exercises: slots(2), workSec: 30, rounds: 2, restAfterSec: 60 }),
  },
  {
    id: "five-rounds",
    label: "5 × 3 min rounds, 1 min rest",
    hint: "19:00 · bag work or sparring rounds",
    make: () => ({
      type: "rounds",
      name: "Bag rounds",
      color: blockColor("Bag rounds"),
      exercises: [{ name: "Round" }],
      workSec: 180,
      rounds: 5,
      restBetweenRoundsSec: 60,
    }),
  },
  {
    id: "custom",
    label: "Custom block",
    hint: "Set exercises, time and rounds yourself",
    make: () => ({ type: "intervals", name: "Block", color: blockColor("Block"), exercises: slots(1), workSec: 45, rounds: 1 }),
  },
  {
    id: "rest",
    label: "Rest",
    hint: "2:00 · water break between parts",
    make: () => ({ type: "rest", name: "Rest", color: blockColor("rest"), exercises: [], workSec: 120, rounds: 1 }),
  },
];

let counter = 0;
/** A block id that is unique within this page; ids only need to be unique within one workout. */
export function newBlockId(): string {
  counter += 1;
  return `b${Date.now().toString(36)}${counter.toString(36)}`;
}

export function blockFromPreset(presetId: string): Block {
  const preset = BLOCK_PRESETS.find((p) => p.id === presetId) ?? BLOCK_PRESETS[0]!;
  return { id: newBlockId(), ...preset.make() };
}

/** A block's own length in seconds, without the rest after it. Always calculated, never typed. */
export function blockDurationSec(block: Block): number {
  if (block.type === "rest") return block.workSec;
  const rounds = Math.max(1, Math.floor(block.rounds) || 1);
  const perRound = block.exercises.reduce((sum, e) => sum + (e.workSec ?? block.workSec), 0);
  return perRound * rounds + (block.restBetweenRoundsSec ?? 0) * (rounds - 1);
}

/** The rest that follows block `index`, as the timeline will run it. */
export function restAfterSec(workout: Workout, index: number): number {
  const block = workout.blocks[index];
  const next = workout.blocks[index + 1];
  if (!block || !next || block.type === "rest") return 0;
  return block.restAfterSec ?? (next.type !== "rest" ? (workout.autoRestSec ?? 0) : 0);
}

/** Moves one item in a list, returning a new list. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length || to < 0 || to >= list.length) return list;
  const copy = list.slice();
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item!);
  return copy;
}

export type WarningLevel = "error" | "warning";

export interface WorkoutWarning {
  level: WarningLevel;
  /** Block it is about, if any, so the builder can point at it. */
  blockIndex?: number;
  message: string;
}

export interface LintOptions {
  /** Home workouts need a bodyweight version of every kettlebell move. */
  audience?: "class" | "home";
}

export function isKettlebell(e: BlockExercise): boolean {
  return (e.equipment ?? []).some((x) => /kettlebell/i.test(x)) || /kettle\s*bell|\bkb\b/i.test(e.name);
}

/**
 * Checks a workout as the coach builds it. Errors stop publishing; warnings
 * are things a coach probably wants to know ("no rest between blocks 3 and 4").
 */
export function lintWorkout(workout: Workout, options: LintOptions = {}): WorkoutWarning[] {
  const out: WorkoutWarning[] = [];
  const n = workout.blocks.length;
  if (n === 0) out.push({ level: "error", message: "Add at least one block." });

  workout.blocks.forEach((b, i) => {
    const label = `Block ${i + 1} (${b.name || "unnamed"})`;
    if (!b.name.trim()) out.push({ level: "error", blockIndex: i, message: `Block ${i + 1} needs a name.` });
    if (b.type !== "rest") {
      if (b.exercises.length === 0) out.push({ level: "error", blockIndex: i, message: `${label} has no exercises.` });
      b.exercises.forEach((e, j) => {
        if (!e.name.trim()) out.push({ level: "error", blockIndex: i, message: `${label}: exercise ${j + 1} needs a name.` });
        const sec = e.workSec ?? b.workSec;
        if (!(sec > 0)) out.push({ level: "error", blockIndex: i, message: `${label}: ${e.name || `exercise ${j + 1}`} needs a time.` });
      });
      if (!(b.rounds >= 1)) out.push({ level: "error", blockIndex: i, message: `${label} needs at least 1 round.` });
    } else if (!(b.workSec > 0)) {
      out.push({ level: "error", blockIndex: i, message: `${label} needs a length.` });
    }

    const next = workout.blocks[i + 1];
    if (next && b.type !== "rest" && next.type !== "rest" && restAfterSec(workout, i) === 0) {
      out.push({ level: "warning", blockIndex: i, message: `No rest between blocks ${i + 1} and ${i + 2}.` });
    }
    if (next && b.type === "rest" && next.type === "rest") {
      out.push({ level: "warning", blockIndex: i, message: `Blocks ${i + 1} and ${i + 2} are both rest.` });
    }
    if (i === n - 1 && b.type === "rest") {
      out.push({ level: "warning", blockIndex: i, message: "The workout ends with rest." });
    }
    if (b.type === "rest" && i === 0) {
      out.push({ level: "warning", blockIndex: i, message: "The workout starts with rest." });
    }

    if (options.audience === "home" && b.type !== "rest") {
      for (const e of b.exercises) {
        if (e.name.trim() && isKettlebell(e) && !e.bodyweightAlternative?.trim()) {
          out.push({
            level: "error",
            blockIndex: i,
            message: `${e.name} needs a bodyweight version before this home workout can be published.`,
          });
        }
      }
    }
  });

  return out;
}
