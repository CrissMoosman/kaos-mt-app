/**
 * Workout model: a workout is an ordered list of blocks. `compile()` turns the
 * blocks into one flat timeline of segments, and every screen reads only that.
 */

/** MVP block types. Tabata, EMOM, AMRAP and reps-based blocks come later. */
export type BlockType = "intervals" | "rounds" | "continuous" | "rest";

export interface BlockExercise {
  /** Id in the exercise library, once that exists. */
  exerciseId?: string;
  /** Copied into the workout so renaming a library exercise never changes it. */
  name: string;
  /** Overrides the block's `workSec` for this exercise only. */
  workSec?: number;
  equipment?: string[];
  /** Bodyweight version for members training at home without a kettlebell. */
  bodyweightAlternative?: string;
  /** Set on a swapped exercise: the kettlebell move it replaces. */
  swappedFrom?: string;
}

export interface Block {
  id: string;
  type: BlockType;
  name: string;
  /** Display colour, as a #rrggbb hex string. */
  color?: string;
  notes?: string;
  exercises: BlockExercise[];
  /** Work time per exercise, in seconds. For a rest block, the rest length. */
  workSec: number;
  /** How many times the exercise list repeats. */
  rounds: number;
  restBetweenRoundsSec?: number;
  /** Rest after this block. Undefined means use the workout's `autoRestSec`. */
  restAfterSec?: number;
}

export interface Workout {
  id: string;
  name: string;
  blocks: Block[];
  /** Rest inserted between blocks that don't set `restAfterSec` themselves. */
  autoRestSec?: number;
  /** What the workout trains, for the member library's filter (see FOCUS_OPTIONS). */
  focus?: string[];
  /** Meanings of the abbreviations its names use, e.g. SDHP = Sumo deadlift high pull. */
  glossary?: GlossaryEntry[];
}

export interface GlossaryEntry {
  /** As written in exercise names, e.g. "SDHP". */
  term: string;
  meaning: string;
}

export type SegmentKind = "prep" | "work" | "rest";

export interface Segment {
  index: number;
  kind: SegmentKind;
  label: string;
  /** Block this segment belongs to; -1 for the prep countdown. */
  blockIndex: number;
  blockName: string;
  /** 1-based round within the block. */
  round: number;
  rounds: number;
  /** Exercise position within the block; -1 for rest and prep. */
  exerciseIndex: number;
  /** True for the rest that follows a block (as opposed to rest between rounds). */
  restAfterBlock: boolean;
  startMs: number;
  durationMs: number;
  /**
   * Index in the compiled (base) timeline. Live changes such as an added rest
   * renumber `index`; this stays put, so "+30 s" lands on the right segment.
   * Undefined means the same as `index`.
   */
  baseIndex?: number;
  /** A rest the coach added during the class. */
  inserted?: boolean;
}

export interface Timeline {
  segments: Segment[];
  totalMs: number;
}
