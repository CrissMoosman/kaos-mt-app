import type { Segment, Timeline, Workout } from "./types";

export interface CompileOptions {
  /** Length of the "get ready" countdown before the first block. */
  prepSec?: number;
}

type NewSegment = Omit<Segment, "index" | "startMs">;

/** Turns a workout's blocks into one flat, ordered timeline of timed segments. */
export function compile(workout: Workout, options: CompileOptions = {}): Timeline {
  const segments: Segment[] = [];
  let t = 0;

  const push = (s: NewSegment) => {
    if (!(s.durationMs > 0)) return;
    segments.push({ ...s, index: segments.length, startMs: t });
    t += s.durationMs;
  };

  const rest = (blockIndex: number, blockName: string, sec: number, restAfterBlock: boolean, round = 1, rounds = 1) =>
    push({
      kind: "rest",
      label: "Rest",
      blockIndex,
      blockName,
      round,
      rounds,
      exerciseIndex: -1,
      restAfterBlock,
      durationMs: sec * 1000,
    });

  const prepSec = options.prepSec ?? 0;
  if (prepSec > 0) {
    push({
      kind: "prep",
      label: "Get ready",
      blockIndex: -1,
      blockName: workout.blocks[0]?.name ?? "",
      round: 1,
      rounds: 1,
      exerciseIndex: -1,
      restAfterBlock: false,
      durationMs: prepSec * 1000,
    });
  }

  workout.blocks.forEach((block, bi) => {
    const isLast = bi === workout.blocks.length - 1;

    if (block.type === "rest") {
      rest(bi, block.name, block.workSec, true);
      return;
    }

    const rounds = Math.max(1, Math.floor(block.rounds) || 1);
    for (let round = 1; round <= rounds; round++) {
      block.exercises.forEach((exercise, ei) =>
        push({
          kind: "work",
          label: exercise.name,
          blockIndex: bi,
          blockName: block.name,
          round,
          rounds,
          exerciseIndex: ei,
          restAfterBlock: false,
          durationMs: (exercise.workSec ?? block.workSec) * 1000,
        }),
      );
      if (round < rounds && block.restBetweenRoundsSec) {
        rest(bi, block.name, block.restBetweenRoundsSec, false, round, rounds);
      }
    }

    const next = workout.blocks[bi + 1];
    const restAfter =
      block.restAfterSec ?? (next && next.type !== "rest" ? (workout.autoRestSec ?? 0) : 0);
    if (!isLast && restAfter > 0) rest(bi, block.name, restAfter, true);
  });

  return { segments, totalMs: t };
}

export interface WorkoutSummary {
  totalMs: number;
  workMs: number;
  restMs: number;
  blocks: number;
  workIntervals: number;
  uniqueExercises: string[];
  equipment: string[];
}

/** Totals shown in the builder, the lobby screen and stored at publish. */
export function summarize(workout: Workout): WorkoutSummary {
  const { segments, totalMs } = compile(workout);
  let workMs = 0;
  let restMs = 0;
  let workIntervals = 0;
  for (const s of segments) {
    if (s.kind === "work") {
      workMs += s.durationMs;
      workIntervals++;
    } else if (s.kind === "rest") {
      restMs += s.durationMs;
    }
  }

  const unique = new Map<string, string>();
  const equipment = new Map<string, string>();
  for (const block of workout.blocks) {
    for (const ex of block.exercises) {
      const key = ex.name.trim().toLowerCase();
      if (!unique.has(key)) unique.set(key, ex.name.trim());
      for (const item of ex.equipment ?? []) {
        const k = item.trim().toLowerCase();
        if (!equipment.has(k)) equipment.set(k, item.trim());
      }
    }
  }

  return {
    totalMs,
    workMs,
    restMs,
    blocks: workout.blocks.length,
    workIntervals,
    uniqueExercises: [...unique.values()],
    equipment: [...equipment.values()],
  };
}
