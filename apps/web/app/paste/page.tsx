"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  EXAMPLE_WORKOUT_NAME,
  EXAMPLE_WORKOUT_TEXT,
  formatClock,
  parseWorkoutJson,
  parseWorkoutText,
  summarize,
  type Workout,
} from "@kaos/engine";
import { saveWorkout } from "@/lib/storage";
import { hasSupabase, supabase } from "@/lib/supabase";
import { GYM_ID, errorText, saveAndPublish, type WorkoutRow } from "@/lib/db";

type Mode = "text" | "json";

export default function PastePage() {
  const [mode, setMode] = useState<Mode>("text");
  const [name, setName] = useState(EXAMPLE_WORKOUT_NAME);
  const [text, setText] = useState(EXAMPLE_WORKOUT_TEXT);
  const [json, setJson] = useState("");
  const [canSave, setCanSave] = useState(false);
  const [editing, setEditing] = useState<WorkoutRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Signed-in coaches can save to the gym. ?workout=<id> opens a saved workout as JSON.
  useEffect(() => {
    if (!hasSupabase()) return;
    const db = supabase();
    void (async () => {
      const { data } = await db.auth.getSession();
      const user = data.session?.user;
      if (!user || user.is_anonymous) return;
      const m = await db.from("organization_members").select("role").eq("organization_id", GYM_ID).eq("user_id", user.id).maybeSingle();
      if (m.data?.role !== "admin" && m.data?.role !== "coach") return;
      setCanSave(true);

      const id = new URLSearchParams(window.location.search).get("workout");
      if (!id) return;
      const w = await db.from("workouts").select("*").eq("id", id).single();
      if (w.error) {
        setError(errorText(w.error));
        return;
      }
      const row = w.data as WorkoutRow;
      setEditing(row);
      setName(row.name);
      setJson(JSON.stringify(stripIds(row.draft), null, 2));
      setMode("json");
    })();
  }, []);

  const parsed = useMemo(() => {
    const workoutName = name.trim() || "Untitled workout";
    if (mode === "text") return parseWorkoutText(text, { id: `pasted-${hash(name + text)}`, name: workoutName });
    return parseWorkoutJson(json, { id: `json-${hash(name + json)}`, name: workoutName });
  }, [mode, name, text, json]);
  const { workout, warnings } = parsed;
  const summary = useMemo(() => summarize(workout), [workout]);
  const ready = workout.blocks.length > 0;

  const switchMode = (next: Mode) => {
    // Carry the current workout over, so text can be fine-tuned as JSON.
    if (next === "json" && ready) setJson(JSON.stringify(stripIds(workout), null, 2));
    setMode(next);
  };

  const tryHere = (speed?: number) => {
    saveWorkout(workout);
    window.location.href = speed ? `/tv/local?speed=${speed}` : "/tv/local";
  };

  const publish = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveAndPublish(supabase(), workout, editing?.id, editing?.audience ?? "class");
      window.location.href = "/coach";
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <main className="page paste">
      <p className="brand">
        <Link href={canSave ? "/coach" : "/"}>KAOSMT</Link>
      </p>
      <h1>{editing ? `Edit ${editing.name}` : "New workout"}</h1>

      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={mode === "text"} className={mode === "text" ? "tab on" : "tab"} onClick={() => switchMode("text")}>
          Paste text
        </button>
        <button role="tab" aria-selected={mode === "json"} className={mode === "json" ? "tab on" : "tab"} onClick={() => switchMode("json")}>
          JSON
        </button>
      </div>

      {mode === "text" ? (
        <p className="muted">
          Write it the usual way: a line like <code>Cardio - 4 minutes</code> starts a block, lines like{" "}
          <code>0:00 - Punching Jacks</code> add exercises, and <code>Rest - 1 minute</code> adds rest after the block.
        </p>
      ) : (
        <p className="muted">
          Blocks with <code>name</code>, <code>workSec</code>, <code>rounds</code>, <code>restAfterSec</code> and{" "}
          <code>exercises</code>. Switching from text fills this in, so you can adjust timings exactly.
        </p>
      )}

      <div className="paste-grid">
        <section>
          <label className="field">
            <span>Workout name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>{mode === "text" ? "Workout text" : "Workout JSON"}</span>
            {mode === "text" ? (
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={24} spellCheck={false} />
            ) : (
              <textarea value={json} onChange={(e) => setJson(e.target.value)} rows={24} spellCheck={false} />
            )}
          </label>
        </section>

        <section>
          <div className="summary">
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
            <div>
              <strong>{summary.uniqueExercises.length}</strong> exercises
            </div>
          </div>

          {warnings.length > 0 && (
            <ul className="warnings">
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}

          <table className="blocks">
            <thead>
              <tr>
                <th>#</th>
                <th>Block</th>
                <th>Exercises</th>
                <th>Work</th>
                <th>Rounds</th>
                <th>Rest after</th>
              </tr>
            </thead>
            <tbody>
              {workout.blocks.map((b, i) => (
                <tr key={`${b.id}-${i}`}>
                  <td>{i + 1}</td>
                  <td>
                    <span className="swatch" style={{ background: b.color }} />
                    {b.name}
                  </td>
                  <td>{b.type === "rest" ? "Rest" : b.exercises.map((e) => e.name).join(", ")}</td>
                  <td>
                    {b.exercises.some((e) => e.workSec !== undefined)
                      ? b.exercises.map((e) => `${e.workSec ?? b.workSec} s`).join(", ")
                      : `${b.workSec} s`}
                  </td>
                  <td>{b.type === "rest" ? "" : b.rounds}</td>
                  <td>{b.restAfterSec ? `${b.restAfterSec} s` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {summary.equipment.length > 0 && <p className="muted">Equipment: {summary.equipment.join(", ")}</p>}
          {error && <p className="error">{error}</p>}

          <div className="actions">
            {canSave && !editing && (
              <button
                className="btn"
                disabled={!ready}
                onClick={() => {
                  saveWorkout(workout);
                  window.location.href = "/builder?from=paste";
                }}
              >
                Open in builder
              </button>
            )}
            {canSave && (
              <button className={editing ? "btn" : "btn secondary"} disabled={!ready || busy} onClick={publish}>
                {busy ? "Saving…" : editing ? "Publish new version" : "Save and publish"}
              </button>
            )}
            <button className="btn secondary" disabled={!ready} onClick={() => tryHere()}>
              Try it on this screen
            </button>
            <button className="btn secondary" disabled={!ready} onClick={() => tryHere(10)}>
              Preview at 10× speed
            </button>
          </div>
          {!canSave && hasSupabase() && (
            <p className="muted small">
              <Link href="/login">Sign in</Link> as a coach to save workouts for the gym TV.
            </p>
          )}
        </section>
      </div>
    </main>
  );
}

/** Ids are made fresh on import, so the JSON a coach edits stays short. */
function stripIds(w: Workout): object {
  return {
    name: w.name,
    ...(w.autoRestSec !== undefined ? { autoRestSec: w.autoRestSec } : {}),
    blocks: w.blocks.map(({ id: _id, color: _color, ...b }) => ({
      ...b,
      exercises: b.exercises.map((e) => (e.equipment && e.equipment.length === 0 ? { ...e, equipment: undefined } : e)),
    })),
  };
}

function hash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
