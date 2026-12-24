import type { GlossaryEntry, Workout } from "./types";

/**
 * Abbreviations: coaches write "KB SDHP" and keep a key such as
 * "SDHP = Sumo deadlift high pull". Names stay short on the TV; the meanings
 * travel with the workout so the TV and phones can show them.
 */

export const MAX_TERM_LENGTH = 20;
export const MAX_MEANING_LENGTH = 120;

/** A key line in pasted text: "SDHP = Sumo deadlift high pull". */
const KEY_LINE = new RegExp(`^([^=]{1,${MAX_TERM_LENGTH}}?)\\s*=\\s*(.+)$`);
/** A heading over the key, which needs no warning: "Key", "Abbreviations:". */
export const KEY_HEADING = /^(key|legend|glossary|abbreviations?|abbrevs?)\s*:?$/i;

export function parseKeyLine(line: string): GlossaryEntry | null {
  const m = KEY_LINE.exec(line);
  if (!m) return null;
  const term = m[1]!.trim();
  const meaning = m[2]!.trim().slice(0, MAX_MEANING_LENGTH);
  return term && meaning ? { term, meaning } : null;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const sameTerm = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whole-word, case-insensitive match, so "KB" finds "KB Swings" but not "Kebab". */
function termPattern(term: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escape(term)}(?![\\p{L}\\p{N}])`, "iu");
}

/** Entries whose term appears in the text, in the order they appear. */
export function termsIn(text: string | undefined, glossary: GlossaryEntry[] | undefined): GlossaryEntry[] {
  if (!text || !glossary?.length) return [];
  return glossary
    .map((g) => ({ g, at: text.search(termPattern(g.term)) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((x) => x.g);
}

/** Later entries win when two define the same term. */
export function mergeGlossary(...lists: GlossaryEntry[][]): GlossaryEntry[] {
  const out: GlossaryEntry[] = [];
  for (const list of lists) {
    for (const e of list) {
      const i = out.findIndex((o) => sameTerm(o.term, e.term));
      if (i >= 0) out[i] = e;
      else out.push(e);
    }
  }
  return out;
}

/** Every name a member could see: block names, exercises and their bodyweight versions. */
function namesOf(workout: Workout): string[] {
  return workout.blocks.flatMap((b) => [
    b.name,
    ...b.exercises.flatMap((e) => [e.name, e.bodyweightAlternative ?? "", e.swappedFrom ?? ""]),
  ]);
}

/**
 * Sets the workout's key to the entries it uses, in the order they first
 * appear. `keep` entries (written into this workout's own text) stay even if
 * unused, and win over `entries` (the gym's list).
 */
export function applyGlossary(workout: Workout, entries: GlossaryEntry[], keep: GlossaryEntry[] = []): Workout {
  const candidates = mergeGlossary(entries, keep);
  const text = namesOf(workout).join("\n");
  const used = termsIn(text, candidates);
  const extra = keep
    .map((k) => candidates.find((c) => sameTerm(c.term, k.term))!)
    .filter((k) => !used.some((u) => sameTerm(u.term, k.term)));
  const glossary = mergeGlossary(used, extra);
  const { glossary: _old, ...rest } = workout;
  return glossary.length ? { ...rest, glossary } : rest;
}

/** Reads a stored glossary, dropping anything malformed. */
export function cleanGlossary(raw: unknown): GlossaryEntry[] {
  if (!Array.isArray(raw)) return [];
  return mergeGlossary(
    raw
      .filter((e): e is { term: unknown; meaning: unknown } => typeof e === "object" && e !== null)
      .map((e) => ({
        term: typeof e.term === "string" ? e.term.trim().slice(0, MAX_TERM_LENGTH) : "",
        meaning: typeof e.meaning === "string" ? e.meaning.trim().slice(0, MAX_MEANING_LENGTH) : "",
      }))
      .filter((e) => e.term && e.meaning),
  );
}
