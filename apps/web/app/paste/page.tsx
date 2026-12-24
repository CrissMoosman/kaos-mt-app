"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  EXAMPLE_WORKOUT_NAME,
  EXAMPLE_WORKOUT_TEXT,
  formatClock,
  parseWorkoutJson,
  parseWorkoutText,
  summarize,
  termsIn,
  type GlossaryEntry,
  type Workout,
} from "@kaos/engine";
import { saveWorkout } from "@/lib/storage";
import { hasSupabase, supabase } from "@/lib/supabase";
import { GYM_ID, errorText, saveAndPublish, type WorkoutRow } from "@/lib/db";
import { AppShell } from "@/components/nav/AppShell";
import { AbbreviationList } from "@/components/coach/Abbreviations";
import { addAbbreviation, loadAbbreviations, type Abbreviation } from "@/lib/abbreviations";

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
  const [abbreviations, setAbbreviations] = useState<Abbreviation[]>([]);

  const loadList = useCallback(async () => {
    if (!hasSupabase()) return;
    try {
      setAbbreviations(await loadAbbreviations(supabase()));
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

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
      void loadList();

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
  }, [loadList]);

  const gymList = useMemo<GlossaryEntry[]>(() => abbreviations.map(({ term, meaning }) => ({ term, meaning })), [abbreviations]);
  const parsed = useMemo(() => {
    const workoutName = name.trim() || "Untitled workout";
    if (mode === "text") return parseWorkoutText(text, { id: `pasted-${hash(name + text)}`, name: workoutName, glossary: gymList });
    return parseWorkoutJson(json, { id: `json-${hash(name + json)}`, name: workoutName, glossary: gymList });
  }, [mode, name, text, json, gymList]);
  const { workout, warnings } = parsed;
  const key = workout.glossary ?? [];
  // Meanings written in this paste that the gym's list doesn't have yet.
  const newTerms = key.filter((g) => !gymList.some((a) => a.term.toLowerCase() === g.term.toLowerCase()));
  const unexplained = useMemo(() => unexplainedTerms(workout), [workout]);
  const [savingTerms, setSavingTerms] = useState(false);
  const saveNewTerms = async () => {
    setSavingTerms(true);
    setError(null);
    try {
      for (const t of newTerms) await addAbbreviation(supabase(), t.term, t.meaning);
    } catch (e) {
      setError(errorText(e));
    }
    await loadList();
    setSavingTerms(false);
  };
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
    <AppShell active="/paste" className="page paste">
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
          Explain an abbreviation with a line like <code>SDHP = Sumo deadlift high pull</code>
          {canSave ? ", or add it to the gym’s list below so every workout knows it." : "."}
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

          {key.length > 0 && (
            <div className="glossary-box">
              <h3>Key</h3>
              <dl className="glossary">
                {key.map((g) => (
                  <div key={g.term}>
                    <dt>{g.term}</dt>
                    <dd>{g.meaning}</dd>
                  </div>
                ))}
              </dl>
              {canSave && newTerms.length > 0 && (
                <button className="btn secondary" disabled={savingTerms} onClick={() => void saveNewTerms()}>
                  {savingTerms ? "Adding…" : `Add ${newTerms.map((t) => t.term).join(", ")} to the gym’s list`}
                </button>
              )}
            </div>
          )}
          {unexplained.length > 0 && (
            <p className="muted small">
              No meaning yet for {unexplained.join(", ")}. Add a line like <code>{unexplained[0]} = …</code>
              {canSave ? " or add it to the gym’s list." : "."}
            </p>
          )}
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
          {canSave && (
            <details className="abbrev-details">
              <summary>Gym abbreviations ({abbreviations.length})</summary>
              <AbbreviationList db={supabase()} items={abbreviations} onChanged={loadList} />
            </details>
          )}
          {!canSave && hasSupabase() && (
            <p className="muted small">
              <Link href="/login?next=/paste">Sign in</Link> as a coach to save workouts for the gym TV.
            </p>
          )}
        </section>
      </div>
    </AppShell>
  );
}

/**
 * Words that look like abbreviations (all capitals, at least two letters, e.g.
 * KB, SDHP, DB2) but have no meaning in the workout's key.
 */
function unexplainedTerms(w: Workout): string[] {
  const names = w.blocks.flatMap((b) => [b.name, ...b.exercises.map((e) => e.name)]).join(" ");
  const words = new Set(
    (names.match(/[\p{L}\p{N}]+/gu) ?? []).filter(
      (word) => word.length <= 8 && word === word.toUpperCase() && (word.match(/\p{Lu}/gu) ?? []).length >= 2,
    ),
  );
  return [...words].filter((word) => termsIn(word, w.glossary).length === 0);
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
