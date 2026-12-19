"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { EXAMPLE_WORKOUT_NAME, EXAMPLE_WORKOUT_TEXT, formatClock, parseWorkoutText, summarize } from "@kaos/engine";
import { saveWorkout } from "@/lib/storage";

export default function PastePage() {
  const [name, setName] = useState(EXAMPLE_WORKOUT_NAME);
  const [text, setText] = useState(EXAMPLE_WORKOUT_TEXT);

  const { workout, warnings } = useMemo(
    () => parseWorkoutText(text, { id: `pasted-${hash(name + text)}`, name: name.trim() || "Untitled workout" }),
    [name, text],
  );
  const summary = useMemo(() => summarize(workout), [workout]);
  const canSend = workout.blocks.length > 0;

  const send = (speed?: number) => {
    saveWorkout(workout);
    window.location.href = speed ? `/tv?speed=${speed}` : "/tv";
  };

  return (
    <main className="page paste">
      <p className="brand">
        <Link href="/">KAOSMT</Link>
      </p>
      <h1>Paste a workout</h1>
      <p className="muted">
        Write it the usual way: a line like <code>Cardio - 4 minutes</code> starts a block, lines like{" "}
        <code>0:00 - Punching Jacks</code> add exercises, and <code>Rest - 1 minute</code> adds rest after the block.
      </p>

      <div className="paste-grid">
        <section>
          <label className="field">
            <span>Workout name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>Workout text</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={24} spellCheck={false} />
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
                <tr key={b.id}>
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

          <div className="actions">
            <button disabled={!canSend} onClick={() => send()}>
              Send to TV
            </button>
            <button className="secondary" disabled={!canSend} onClick={() => send(10)}>
              Preview at 10× speed
            </button>
          </div>
        </section>
      </div>
    </main>
  );
}

function hash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
