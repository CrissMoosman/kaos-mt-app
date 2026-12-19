"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  BLOCK_PRESETS,
  blockColor,
  blockDurationSec,
  blockFromPreset,
  formatClock,
  inferEquipment,
  isKettlebell,
  lintWorkout,
  moveItem,
  newBlockId,
  restAfterSec,
  summarize,
  type Block,
  type BlockExercise,
  type BlockType,
  type Workout,
} from "@kaos/engine";
import { hasSupabase, supabase } from "@/lib/supabase";
import { loadWorkout, saveWorkout } from "@/lib/storage";
import {
  GYM_ID,
  createExercise,
  errorText,
  loadLibrary,
  saveAndPublish,
  saveBodyweight,
  saveDraft,
  type Audience,
  type ExerciseRow,
  type WorkoutRow,
} from "@/lib/db";
import { DurationInput, formatDuration } from "@/components/builder/DurationInput";
import { ExercisePicker } from "@/components/builder/ExercisePicker";

type Load = "loading" | "signed-out" | "ready";
type Msg = { ok: boolean; text: string } | null;

const EMPTY: Workout = { id: "new", name: "", blocks: [] };

export default function BuilderPage() {
  const [load, setLoad] = useState<Load>("loading");
  const [workoutId, setWorkoutId] = useState<string | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [workout, setWorkout] = useState<Workout>(EMPTY);
  const [audience, setAudience] = useState<Audience>("class");
  const [selected, setSelected] = useState(0);
  const [adding, setAdding] = useState(false);
  const [library, setLibrary] = useState<ExerciseRow[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  // Open a saved workout (?workout=), a copy of one (?duplicate=), or what the paste page sent (?from=paste).
  useEffect(() => {
    if (!hasSupabase()) {
      setLoad("signed-out");
      return;
    }
    const db = supabase();
    void (async () => {
      const { data } = await db.auth.getSession();
      const user = data.session?.user;
      if (!user || user.is_anonymous) {
        setLoad("signed-out");
        return;
      }
      const m = await db.from("organization_members").select("role").eq("organization_id", GYM_ID).eq("user_id", user.id).maybeSingle();
      if (m.data?.role !== "admin" && m.data?.role !== "coach") {
        setLoad("signed-out");
        return;
      }
      try {
        setLibrary(await loadLibrary(db));
        const params = new URLSearchParams(window.location.search);
        const openId = params.get("workout") ?? params.get("duplicate");
        if (openId) {
          const { data: row, error } = await db.from("workouts").select("*").eq("id", openId).single();
          if (error) throw error;
          const w = row as WorkoutRow;
          setAudience(w.audience);
          if (params.get("duplicate")) {
            setWorkout(withFreshIds({ ...w.draft, name: `Copy of ${w.name}` }));
            setDirty(true);
          } else {
            setWorkoutId(w.id);
            setVersion(w.current_version);
            setWorkout(w.draft);
          }
        } else if (params.get("from") === "paste") {
          setWorkout(withFreshIds(loadWorkout()));
          setDirty(true);
        } else {
          setWorkout({ ...EMPTY, blocks: [] });
          setAdding(true);
        }
      } catch (e) {
        setMsg({ ok: false, text: errorText(e) });
      }
      setLoad("ready");
    })();
  }, []);

  // Don't lose work by closing the tab.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const summary = useMemo(() => summarize(workout), [workout]);
  const warnings = useMemo(() => {
    const list = lintWorkout(workout, { audience });
    if (!workout.name.trim()) list.unshift({ level: "error", message: "Give the workout a name." });
    return list;
  }, [workout, audience]);
  const errors = warnings.filter((w) => w.level === "error");

  const edit = useCallback((f: (w: Workout) => Workout) => {
    setWorkout((w) => f(w));
    setDirty(true);
    setMsg(null);
  }, []);

  const setBlocks = (blocks: Block[]) => edit((w) => ({ ...w, blocks }));
  const updateBlock = (i: number, patch: Partial<Block>) =>
    edit((w) => ({ ...w, blocks: w.blocks.map((b, j) => (j === i ? { ...b, ...patch } : b)) }));
  const updateExercise = (bi: number, ei: number, patch: Partial<BlockExercise>) =>
    edit((w) => ({
      ...w,
      blocks: w.blocks.map((b, j) =>
        j === bi ? { ...b, exercises: b.exercises.map((e, k) => (k === ei ? { ...e, ...patch } : e)) } : b,
      ),
    }));

  const addBlock = (presetId: string) => {
    const block = blockFromPreset(presetId);
    const at = workout.blocks.length === 0 ? 0 : selected + 1;
    setBlocks([...workout.blocks.slice(0, at), block, ...workout.blocks.slice(at)]);
    setSelected(at);
    setAdding(false);
  };

  const pickExercise = (bi: number, ei: number, e: ExerciseRow) =>
    updateExercise(bi, ei, {
      name: e.name,
      exerciseId: e.id,
      equipment: e.equipment,
      bodyweightAlternative: e.bodyweight ?? undefined,
    });

  const createAndPick = async (bi: number, ei: number, name: string) => {
    try {
      const created = await createExercise(supabase(), name, inferEquipment(name));
      setLibrary((lib) => [...lib, created].sort((a, b) => a.name.localeCompare(b.name)));
      pickExercise(bi, ei, created);
      setMsg({ ok: true, text: `Added “${created.name}” to the exercise library.` });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    }
  };

  const setBodyweight = (bi: number, ei: number, text: string) => updateExercise(bi, ei, { bodyweightAlternative: text || undefined });

  // Remember a bodyweight version in the library, so it's filled in next time.
  const rememberBodyweight = async (exercise: BlockExercise) => {
    if (!exercise.exerciseId) return;
    const libEntry = library.find((e) => e.id === exercise.exerciseId);
    const text = exercise.bodyweightAlternative?.trim() ?? "";
    if (!libEntry || (libEntry.bodyweight ?? "") === text) return;
    try {
      await saveBodyweight(supabase(), exercise.exerciseId, text);
      setLibrary((lib) => lib.map((e) => (e.id === exercise.exerciseId ? { ...e, bodyweight: text || null } : e)));
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    }
  };

  const save = async (publish: boolean) => {
    setBusy(true);
    setMsg(null);
    const w = { ...workout, name: workout.name.trim() };
    try {
      if (publish) {
        const r = await saveAndPublish(supabase(), w, workoutId, audience);
        setWorkoutId(r.workoutId);
        setVersion(r.version.version);
        setMsg({ ok: true, text: `Published version ${r.version.version}. It’s ready to show on a TV from the coach page.` });
      } else {
        const id = await saveDraft(supabase(), w, audience, workoutId);
        setWorkoutId(id);
        setMsg({ ok: true, text: "Draft saved." });
      }
      setDirty(false);
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    }
    setBusy(false);
  };

  // After the first save (or opening a copy), the address points at the saved workout.
  useEffect(() => {
    if (!workoutId) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("workout") !== workoutId) {
      url.search = `?workout=${workoutId}`;
      window.history.replaceState(null, "", url.toString());
    }
  }, [workoutId]);

  const preview = (speed: number) => {
    saveWorkout({ ...workout, name: workout.name || "Preview" });
    window.open(`/tv/local?speed=${speed}`, "kaos-preview");
  };

  if (load === "loading") return <main className="page" />;
  if (load === "signed-out") {
    return (
      <main className="page narrow">
        <p className="brand">KAOSMT</p>
        <h1>Workout builder</h1>
        <p>
          <Link className="btn" href="/login">
            Sign in as a coach
          </Link>
        </p>
      </main>
    );
  }

  const block = workout.blocks[selected];

  return (
    <main className="builder">
      <header className="builder-head">
        <Link className="brand" href="/coach">
          KAOSMT
        </Link>
        <input
          className="title-input"
          aria-label="Workout name"
          placeholder="Workout name"
          value={workout.name}
          onChange={(e) => edit((w) => ({ ...w, name: e.target.value }))}
        />
        <select
          aria-label="Who it’s for"
          value={audience}
          onChange={(e) => {
            setAudience(e.target.value as Audience);
            setDirty(true);
          }}
        >
          <option value="class">Gym class</option>
          <option value="home">Home workout</option>
        </select>
        <span className="muted small">
          {version ? `Version ${version}` : "Not published"}
          {dirty ? " · unsaved changes" : ""}
        </span>
        <span className="head-actions">
          <button className="btn secondary" disabled={busy || !workout.name.trim()} onClick={() => save(false)}>
            Save draft
          </button>
          <button className="btn" disabled={busy || errors.length > 0} onClick={() => save(true)} title={errors[0]?.message}>
            {version ? "Publish new version" : "Publish"}
          </button>
        </span>
      </header>
      {msg && <p className={msg.ok ? "ok builder-msg" : "error builder-msg"}>{msg.text}</p>}

      <div className="builder-grid">
        {/* Blocks */}
        <section className="col blocks-col">
          <h2>Blocks</h2>
          <ol className="block-list">
            {workout.blocks.map((b, i) => {
              const rest = restAfterSec(workout, i);
              return (
                <li key={b.id}>
                  <button
                    className={i === selected && !adding ? "block-item on" : "block-item"}
                    style={{ borderLeftColor: b.color ?? blockColor(b.name) }}
                    onClick={() => {
                      setSelected(i);
                      setAdding(false);
                    }}
                  >
                    <span className="bi-name">
                      {i + 1}. {b.name || "Unnamed"}
                    </span>
                    <span className="bi-shape">
                      {formatClock(blockDurationSec(b) * 1000)} · {shape(b)}
                    </span>
                    {b.type !== "rest" && <span className="bi-ex">{b.exercises.map((e) => e.name || "…").join(" · ")}</span>}
                  </button>
                  {rest > 0 && <div className="bi-rest">+ {formatDuration(rest)} rest</div>}
                </li>
              );
            })}
          </ol>
          <button className="btn secondary wide" onClick={() => setAdding(true)}>
            + Add block
          </button>
        </section>

        {/* Selected block, or the preset picker */}
        <section className="col edit-col">
          {adding || !block ? (
            <>
              <h2>Add a block</h2>
              <p className="muted small">Pick a shape, then type the exercises.</p>
              <div className="presets">
                {BLOCK_PRESETS.map((p) => (
                  <button key={p.id} className="preset" onClick={() => addBlock(p.id)}>
                    <strong>{p.label}</strong>
                    <span className="muted small">{p.hint}</span>
                  </button>
                ))}
              </div>
              {workout.blocks.length > 0 && (
                <button className="link-btn" onClick={() => setAdding(false)}>
                  Cancel
                </button>
              )}
            </>
          ) : (
            <BlockEditor
              key={block.id}
              block={block}
              index={selected}
              count={workout.blocks.length}
              library={library}
              audience={audience}
              autoRest={workout.autoRestSec}
              onChange={(patch) => updateBlock(selected, patch)}
              onExercise={(ei, patch) => updateExercise(selected, ei, patch)}
              onPick={(ei, e) => pickExercise(selected, ei, e)}
              onCreate={(ei, name) => void createAndPick(selected, ei, name)}
              onBodyweight={(ei, text) => setBodyweight(selected, ei, text)}
              onBodyweightDone={(e) => void rememberBodyweight(e)}
              onMove={(to) => {
                setBlocks(moveItem(workout.blocks, selected, to));
                setSelected(to);
              }}
              onDuplicate={() => {
                const copy = { ...block, id: newBlockId(), exercises: block.exercises.map((e) => ({ ...e })) };
                setBlocks([...workout.blocks.slice(0, selected + 1), copy, ...workout.blocks.slice(selected + 1)]);
                setSelected(selected + 1);
              }}
              onDelete={() => {
                setBlocks(workout.blocks.filter((_, j) => j !== selected));
                setSelected(Math.max(0, selected - 1));
              }}
            />
          )}
        </section>

        {/* Totals, warnings, preview */}
        <aside className="col side-col">
          <div className="summary side-summary">
            <div>
              <strong>{formatClock(summary.totalMs)}</strong> total
            </div>
            <div>
              <strong>{formatClock(summary.workMs)}</strong> work
            </div>
            <div>
              <strong>{formatClock(summary.restMs)}</strong> rest
            </div>
            <div>
              <strong>{summary.workIntervals}</strong> intervals
            </div>
          </div>
          <p className="muted small">Equipment: {summary.equipment.length ? summary.equipment.join(", ") : "none"}</p>

          {warnings.length > 0 ? (
            <ul className="lint">
              {warnings.map((w, i) => (
                <li key={i} className={w.level}>
                  {w.blockIndex !== undefined ? (
                    <button
                      className="link-btn"
                      onClick={() => {
                        setSelected(w.blockIndex!);
                        setAdding(false);
                      }}
                    >
                      {w.message}
                    </button>
                  ) : (
                    w.message
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="ok small">Ready to publish.</p>
          )}

          <h2>Preview on TV</h2>
          <p className="muted small">Opens the TV screen in another tab, sped up so you can check every transition.</p>
          <button className="btn secondary" disabled={workout.blocks.length === 0} onClick={() => preview(10)}>
            10× speed
          </button>
          <button className="btn secondary" disabled={workout.blocks.length === 0} onClick={() => preview(30)}>
            30× speed
          </button>
          <button className="btn secondary" disabled={workout.blocks.length === 0} onClick={() => preview(1)}>
            Real time
          </button>

          <h2>Other ways in</h2>
          <p className="small">
            <Link href="/paste">Paste a workout as text</Link>
          </p>
        </aside>
      </div>
    </main>
  );
}

function BlockEditor(props: {
  block: Block;
  index: number;
  count: number;
  library: ExerciseRow[];
  audience: Audience;
  autoRest?: number;
  onChange: (patch: Partial<Block>) => void;
  onExercise: (ei: number, patch: Partial<BlockExercise>) => void;
  onPick: (ei: number, e: ExerciseRow) => void;
  onCreate: (ei: number, name: string) => void;
  onBodyweight: (ei: number, text: string) => void;
  onBodyweightDone: (e: BlockExercise) => void;
  onMove: (to: number) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { block, index } = props;
  const isRest = block.type === "rest";
  const [focusLast, setFocusLast] = useState(false);

  const setType = (type: BlockType) => {
    if (type === "rest") props.onChange({ type, exercises: [], rounds: 1, name: block.name || "Rest" });
    else props.onChange({ type, exercises: block.exercises.length ? block.exercises : [{ name: "" }] });
  };

  return (
    <>
      <div className="edit-head">
        <h2>Block {index + 1}</h2>
        <span>
          <button className="icon-btn" aria-label="Move block up" disabled={index === 0} onClick={() => props.onMove(index - 1)}>
            ↑
          </button>
          <button className="icon-btn" aria-label="Move block down" disabled={index === props.count - 1} onClick={() => props.onMove(index + 1)}>
            ↓
          </button>
          <button className="link-btn" onClick={props.onDuplicate}>
            Duplicate
          </button>{" "}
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
              {props.index === props.count - 1 ? (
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
          <ol className="ex-list">
            {block.exercises.map((e, ei) => {
              const kb = isKettlebell(e);
              const needsBw = kb && props.audience === "home" && !e.bodyweightAlternative?.trim();
              return (
                <li key={ei} className="ex-row">
                  <div className="ex-main">
                    <span className="ex-num">{ei + 1}</span>
                    <ExercisePicker
                      value={e.name}
                      library={props.library}
                      autoFocus={focusLast && ei === block.exercises.length - 1}
                      onType={(name) =>
                        props.onExercise(ei, { name, exerciseId: undefined, equipment: inferEquipment(name), bodyweightAlternative: undefined })
                      }
                      onPick={(x) => props.onPick(ei, x)}
                      onCreate={(name) => props.onCreate(ei, name)}
                    />
                    <DurationInput
                      label="Time for this exercise"
                      allowEmpty
                      placeholder={formatDuration(block.workSec)}
                      value={e.workSec}
                      onChange={(sec) => props.onExercise(ei, { workSec: sec })}
                    />
                    <button
                      className="icon-btn"
                      aria-label="Move exercise up"
                      disabled={ei === 0}
                      onClick={() => props.onChange({ exercises: moveItem(block.exercises, ei, ei - 1) })}
                    >
                      ↑
                    </button>
                    <button
                      className="icon-btn"
                      aria-label="Remove exercise"
                      onClick={() => props.onChange({ exercises: block.exercises.filter((_, k) => k !== ei) })}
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
                        onChange={(ev) => props.onBodyweight(ei, ev.target.value)}
                        onBlur={() => props.onBodyweightDone(e)}
                      />
                    </label>
                  )}
                </li>
              );
            })}
          </ol>
          <button
            className="btn secondary"
            onClick={() => {
              setFocusLast(true);
              props.onChange({ exercises: [...block.exercises, { name: "" }] });
            }}
          >
            + Add exercise
          </button>
        </>
      )}
    </>
  );
}

function shape(b: Block): string {
  if (b.type === "rest") return "rest";
  const n = b.exercises.length;
  const same = b.exercises.every((e) => e.workSec === undefined);
  const base = same ? `${n} × ${formatDuration(b.workSec)}` : `${n} exercises`;
  return b.rounds > 1 ? `${base} × ${b.rounds} rounds` : base;
}

/** Copies get new block ids so they never clash with the original's. */
function withFreshIds(w: Workout): Workout {
  return { ...w, id: "new", blocks: w.blocks.map((b) => ({ ...b, id: newBlockId() })) };
}
