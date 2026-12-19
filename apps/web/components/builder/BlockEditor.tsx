"use client";

import { useRef, useState } from "react";
import {
  blockColor,
  blockDurationSec,
  formatClock,
  inferEquipment,
  isKettlebell,
  moveItem,
  type Block,
  type BlockExercise,
  type BlockType,
} from "@kaos/engine";
import type { Audience, ExerciseRow } from "@/lib/db";
import { DurationInput, formatDuration } from "./DurationInput";
import { ExercisePicker } from "./ExercisePicker";
import { DragHandle, SortableList } from "./Sortable";

let exCounter = 0;
const newExId = () => `x${++exCounter}`;

export function BlockEditor(props: {
  block: Block;
  index: number;
  count: number;
  library: ExerciseRow[];
  audience: Audience;
  autoRest?: number;
  onChange: (patch: Partial<Block>) => void;
  onPick: (ei: number, e: ExerciseRow) => void;
  onCreate: (ei: number, name: string) => void;
  onBodyweightDone: (e: BlockExercise) => void;
  onMove: (to: number) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onSaveTemplate: () => void;
}) {
  const { block, index } = props;
  const isRest = block.type === "rest";
  const [focusLast, setFocusLast] = useState(false);

  // Exercises have no ids of their own; these keep each row (and its input
  // focus) attached to the right exercise while rows are dragged around.
  const ids = useRef<string[]>([]);
  if (ids.current.length !== block.exercises.length) {
    ids.current = block.exercises.map((_, i) => ids.current[i] ?? newExId());
  }

  const setExercises = (exercises: BlockExercise[], nextIds: string[]) => {
    ids.current = nextIds;
    props.onChange({ exercises });
  };
  const patchExercise = (ei: number, patch: Partial<BlockExercise>) =>
    props.onChange({ exercises: block.exercises.map((e, k) => (k === ei ? { ...e, ...patch } : e)) });

  const setType = (type: BlockType) => {
    if (type === "rest") props.onChange({ type, exercises: [], rounds: 1, name: block.name || "Rest", color: blockColor("rest") });
    else props.onChange({ type, exercises: block.exercises.length ? block.exercises : [{ name: "" }] });
  };

  return (
    <div className="block-editor">
      <div className="edit-head">
        <h2>
          Block {index + 1} · {formatClock(blockDurationSec(block) * 1000)}
        </h2>
        <span className="edit-tools">
          <button className="icon-btn" aria-label="Move block up" disabled={index === 0} onClick={() => props.onMove(index - 1)}>
            ↑
          </button>
          <button className="icon-btn" aria-label="Move block down" disabled={index === props.count - 1} onClick={() => props.onMove(index + 1)}>
            ↓
          </button>
          <button className="link-btn" onClick={props.onDuplicate}>
            Duplicate
          </button>
          <button className="link-btn" onClick={props.onSaveTemplate}>
            Save for reuse
          </button>
          <button className="link-btn danger" onClick={props.onDelete}>
            Delete
          </button>
        </span>
      </div>

      <div className="form-grid">
        <label className="field">
          <span>Name</span>
          <input
            value={block.name}
            onChange={(e) => props.onChange({ name: e.target.value, color: blockColor(isRest ? "rest" : e.target.value) })}
          />
        </label>
        <label className="field">
          <span>Type</span>
          <select value={block.type} onChange={(e) => setType(e.target.value as BlockType)}>
            <option value="intervals">Intervals</option>
            <option value="rounds">Rounds</option>
            <option value="rest">Rest</option>
          </select>
        </label>
        <label className="field">
          <span>{isRest ? "Rest length" : block.type === "rounds" ? "Round length" : "Work per exercise"}</span>
          <DurationInput value={block.workSec} onChange={(sec) => sec !== undefined && props.onChange({ workSec: sec })} />
        </label>
        {!isRest && (
          <>
            <label className="field">
              <span>Rounds</span>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={50}
                value={block.rounds}
                onChange={(e) => props.onChange({ rounds: Math.max(1, Math.min(50, Math.floor(Number(e.target.value)) || 1)) })}
              />
            </label>
            <label className="field">
              <span>Rest between rounds</span>
              <DurationInput
                allowEmpty
                placeholder="none"
                value={block.restBetweenRoundsSec}
                onChange={(sec) => props.onChange({ restBetweenRoundsSec: sec || undefined })}
              />
            </label>
            <label className="field">
              <span>Rest after block</span>
              {index === props.count - 1 ? (
                <input disabled value="" placeholder="Last block: workout ends" />
              ) : (
                <DurationInput
                  allowEmpty
                  placeholder={props.autoRest ? `auto ${formatDuration(props.autoRest)}` : "none"}
                  value={block.restAfterSec}
                  onChange={(sec) => props.onChange({ restAfterSec: sec })}
                />
              )}
            </label>
          </>
        )}
      </div>

      {!isRest && (
        <>
          <h3>Exercises</h3>
          <SortableList
            className="ex-list"
            label="this exercise"
            ids={ids.current}
            onMove={(from, to) => setExercises(moveItem(block.exercises, from, to), moveItem(ids.current, from, to))}
          >
            {(_id, ei, handle) => {
              const e = block.exercises[ei]!;
              const kb = isKettlebell(e);
              const needsBw = kb && props.audience === "home" && !e.bodyweightAlternative?.trim();
              return (
                <div className="ex-row">
                  <div className="ex-main">
                    <DragHandle handle={handle} label={`Drag ${e.name || `exercise ${ei + 1}`}`} />
                    <ExercisePicker
                      value={e.name}
                      library={props.library}
                      autoFocus={focusLast && ei === block.exercises.length - 1}
                      onType={(name) =>
                        patchExercise(ei, { name, exerciseId: undefined, equipment: inferEquipment(name), bodyweightAlternative: undefined })
                      }
                      onPick={(x) => props.onPick(ei, x)}
                      onCreate={(name) => props.onCreate(ei, name)}
                    />
                    <DurationInput
                      label="Time for this exercise"
                      allowEmpty
                      placeholder={formatDuration(block.workSec)}
                      value={e.workSec}
                      onChange={(sec) => patchExercise(ei, { workSec: sec })}
                    />
                    <button
                      className="icon-btn"
                      aria-label={`Remove ${e.name || `exercise ${ei + 1}`}`}
                      onClick={() =>
                        setExercises(
                          block.exercises.filter((_, k) => k !== ei),
                          ids.current.filter((_, k) => k !== ei),
                        )
                      }
                    >
                      ✕
                    </button>
                  </div>
                  {kb && (
                    <label className={needsBw ? "bw needs" : "bw"}>
                      <span>Bodyweight version</span>
                      <input
                        value={e.bodyweightAlternative ?? ""}
                        placeholder="e.g. Squat Jumps"
                        onChange={(ev) => patchExercise(ei, { bodyweightAlternative: ev.target.value || undefined })}
                        onBlur={() => props.onBodyweightDone(e)}
                      />
                    </label>
                  )}
                </div>
              );
            }}
          </SortableList>
          <button
            className="btn secondary"
            onClick={() => {
              setFocusLast(true);
              setExercises([...block.exercises, { name: "" }], [...ids.current, newExId()]);
            }}
          >
            + Add exercise
          </button>
        </>
      )}
    </div>
  );
}
