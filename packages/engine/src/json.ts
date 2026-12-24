import type { Block, BlockExercise, BlockType, Workout } from "./types";
import { blockColor, inferEquipment, type ParseOptions, type ParseResult } from "./parse";
import { applyGlossary, cleanGlossary } from "./glossary";

const TYPES: BlockType[] = ["intervals", "rounds", "continuous", "rest"];
/** Longest single segment we accept: anything longer is almost certainly a typo. */
const MAX_SEC = 60 * 60;

/**
 * Reads a workout written as JSON. It is forgiving in the same way as text
 * import: exercises can be plain strings, ids and colours are filled in, and
 * anything it can't use becomes a warning instead of an error, so a coach
 * always sees how far it got.
 */
export function parseWorkoutJson(json: string, options: ParseOptions = {}): ParseResult {
  const warnings: string[] = [];
  const empty = (): ParseResult => ({
    workout: { id: options.id ?? "json", name: options.name ?? "Untitled workout", blocks: [] },
    warnings,
  });

  if (!json.trim()) return empty();

  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (e) {
    warnings.push(`This isn’t valid JSON yet: ${(e as Error).message}`);
    return empty();
  }

  // Accept either a whole workout or just its list of blocks.
  const root = Array.isArray(raw) ? { blocks: raw } : raw;
  if (!isObject(root) || !Array.isArray(root.blocks)) {
    warnings.push("Expected an object with a \"blocks\" list.");
    return empty();
  }

  const blocks: Block[] = [];
  root.blocks.forEach((b: unknown, i: number) => {
    const where = `Block ${i + 1}`;
    if (!isObject(b)) {
      warnings.push(`${where} isn’t an object, so it was skipped.`);
      return;
    }
    const name = str(b.name) ?? (b.type === "rest" ? "Rest" : `Block ${i + 1}`);
    const exercises = (Array.isArray(b.exercises) ? b.exercises : [])
      .map((e: unknown, j: number) => exercise(e, `${where}, exercise ${j + 1}`, warnings))
      .filter((e): e is BlockExercise => e !== null);

    let type: BlockType;
    if (typeof b.type === "string" && TYPES.includes(b.type as BlockType)) type = b.type as BlockType;
    else {
      if (b.type !== undefined) warnings.push(`${where}: unknown type "${String(b.type)}", used intervals.`);
      type = exercises.length === 0 && /^(rest|recovery|break)\b/i.test(name) ? "rest" : "intervals";
    }

    const workSec = seconds(b.workSec, `${where}: workSec`, warnings);
    if (workSec === undefined || workSec === 0) {
      warnings.push(`${where} needs a workSec above 0, so it was skipped.`);
      return;
    }
    if (type !== "rest" && exercises.length === 0) {
      warnings.push(`${where} has no exercises, so it was skipped.`);
      return;
    }

    let rounds = 1;
    if (b.rounds !== undefined) {
      if (typeof b.rounds === "number" && Number.isInteger(b.rounds) && b.rounds >= 1 && b.rounds <= 50) rounds = b.rounds;
      else warnings.push(`${where}: rounds must be a whole number from 1 to 50, used 1.`);
    }

    const block: Block = {
      id: `b${blocks.length + 1}`,
      type,
      name,
      color: str(b.color) && /^#[0-9a-f]{6}$/i.test(String(b.color)) ? String(b.color) : blockColor(type === "rest" ? "rest" : name),
      exercises: type === "rest" ? [] : exercises,
      workSec,
      rounds: type === "rest" ? 1 : rounds,
    };
    const notes = str(b.notes);
    if (notes) block.notes = notes;
    const between = seconds(b.restBetweenRoundsSec, `${where}: restBetweenRoundsSec`, warnings);
    if (between) block.restBetweenRoundsSec = between;
    const after = seconds(b.restAfterSec, `${where}: restAfterSec`, warnings);
    if (after !== undefined) block.restAfterSec = after;
    blocks.push(block);
  });

  const workout: Workout = {
    id: options.id ?? "json",
    name: options.name ?? str(root.name) ?? "Untitled workout",
    blocks,
  };
  const autoRest = seconds(root.autoRestSec, "autoRestSec", warnings);
  if (autoRest !== undefined) workout.autoRestSec = autoRest;
  if (Array.isArray(root.focus)) {
    const focus = root.focus.filter((f): f is string => typeof f === "string" && f.trim() !== "").map((f) => f.trim());
    if (focus.length) workout.focus = focus;
  }
  if (root.blocks.length > 0 && blocks.length === 0) warnings.push("No usable blocks yet.");
  if (root.glossary !== undefined && !Array.isArray(root.glossary)) warnings.push("glossary must be a list of { term, meaning }; it was ignored.");
  return { workout: applyGlossary(workout, options.glossary ?? [], cleanGlossary(root.glossary)), warnings };
}

function exercise(e: unknown, where: string, warnings: string[]): BlockExercise | null {
  if (typeof e === "string") {
    const name = e.trim();
    return name ? { name, equipment: inferEquipment(name) } : null;
  }
  if (!isObject(e) || !str(e.name)) {
    warnings.push(`${where} needs a name, so it was skipped.`);
    return null;
  }
  const name = str(e.name)!;
  const out: BlockExercise = { name };
  const workSec = seconds(e.workSec, `${where}: workSec`, warnings);
  if (workSec) out.workSec = workSec;
  out.equipment = Array.isArray(e.equipment)
    ? e.equipment.filter((x): x is string => typeof x === "string" && x.trim() !== "")
    : inferEquipment(name);
  const alt = str(e.bodyweightAlternative);
  if (alt) out.bodyweightAlternative = alt;
  const id = str(e.exerciseId);
  if (id) out.exerciseId = id;
  return out;
}

function seconds(v: unknown, where: string, warnings: string[]): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > MAX_SEC) {
    warnings.push(`${where} must be a number of seconds from 0 to ${MAX_SEC}; it was ignored.`);
    return undefined;
  }
  return Math.round(v);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
