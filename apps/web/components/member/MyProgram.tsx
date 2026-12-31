"use client";

import { useState } from "react";
import type { VersionRow } from "@/lib/db";
import { addDays } from "@/lib/library";
import {
  doneDays,
  programStatus,
  shortDate,
  longDate,
  type MyProgram,
  type MyProgramDay,
  type MyPrograms,
} from "@/lib/programs";

/** Today's workouts across the member's running programs, for the top of the library. */
export function todaysProgramWorkouts(data: MyPrograms | null): { program: MyProgram; day: MyProgramDay }[] {
  if (!data) return [];
  const out: { program: MyProgram; day: MyProgramDay }[] = [];
  for (const program of data.programs) {
    const status = programStatus(program, data.today);
    if (status.kind !== "running") continue;
    for (const day of program.days) if (day.day === status.day && day.version_id) out.push({ program, day });
  }
  return out;
}

/** Ticks a program day off (done = true) or takes the tick back. */
export type MarkDay = (version: VersionRow, date: string, done: boolean) => Promise<void>;

/**
 * The member's training programs: this week first, every day with its
 * workout (tap to open) or note, and a tick for each one done. With
 * `onMark` (staff), the tick on today's and past workouts can be tapped to
 * mark one done, or not done, by hand.
 */
export function MyProgramView(props: {
  data: MyPrograms | null;
  failed: boolean;
  versions: Map<string, VersionRow>;
  onOpen: (versionId: string) => void;
  onMark?: MarkDay;
}) {
  const { data } = props;
  return (
    <>
      <h1>My program</h1>
      {props.failed && <p className="error">Couldn’t load your program. Check your connection and reload the page.</p>}
      {!props.failed && !data && <p className="muted">Loading…</p>}
      {data && data.programs.length === 0 && (
        <div className="card">
          <p>You’re not on a training program right now.</p>
          <p className="muted small">
            Ask a KAOS coach about custom programming. Once they add you to a program, it shows up here with a workout for
            each training day.
          </p>
        </div>
      )}
      {data?.programs.map((p) => (
        <ProgramCard key={p.id} program={p} data={data} versions={props.versions} onOpen={props.onOpen} onMark={props.onMark} />
      ))}
    </>
  );
}

function ProgramCard(props: {
  program: MyProgram;
  data: MyPrograms;
  versions: Map<string, VersionRow>;
  onOpen: (versionId: string) => void;
  onMark?: MarkDay;
}) {
  const { program: p, data } = props;
  const status = programStatus(p, data.today);
  const done = doneDays(p, data.completions);
  const workoutDays = p.days.filter((d) => d.workout_id);
  const doneCount = workoutDays.filter((d) => done.has(d.day)).length;
  const currentWeek = status.kind === "running" ? status.week - 1 : 0;
  const byDay = new Map<number, MyProgramDay[]>();
  for (const d of p.days) byDay.set(d.day, [...(byDay.get(d.day) ?? []), d]);

  return (
    <section className="my-program">
      <header className="my-program-head">
        <h2>{p.name}</h2>
        <p className="muted small">
          {status.kind === "running"
            ? `Week ${status.week} of ${p.weeks} · ends ${longDate(p.ends_on)}`
            : `Starts ${longDate(p.starts_on)} · ${p.weeks} weeks`}
        </p>
        {p.description && <p className="my-program-desc">{p.description}</p>}
        {workoutDays.length > 0 && (
          <div className="my-program-progress">
            <div className="my-program-bar" aria-hidden>
              <span style={{ width: `${(doneCount / workoutDays.length) * 100}%` }} />
            </div>
            <span className="muted small">
              {doneCount} of {workoutDays.length} workouts done
            </span>
          </div>
        )}
      </header>

      {Array.from({ length: p.weeks }, (_, week) => {
        const first = week * 7;
        const weekStart = addDays(p.starts_on, first);
        const inWeek = workoutDays.filter((d) => d.day >= first && d.day < first + 7);
        const weekDone = inWeek.filter((d) => done.has(d.day)).length;
        return (
          <details key={week} className="my-week" open={week === currentWeek}>
            <summary>
              <span>
                <strong>Week {week + 1}</strong>
                <span className="muted small">
                  {" "}
                  · {shortDate(weekStart)} – {shortDate(addDays(weekStart, 6))}
                </span>
              </span>
              <span className="muted small">
                {inWeek.length ? `${weekDone}/${inWeek.length}` : "No workouts"}
                {status.kind === "running" && week === currentWeek && " · this week"}
              </span>
            </summary>
            <ol className="my-days">
              {Array.from({ length: 7 }, (_, i) => {
                const day = first + i;
                const date = addDays(p.starts_on, day);
                const entries = byDay.get(day) ?? [];
                const isToday = date === data.today;
                const past = date < data.today;
                return (
                  <li key={day} className={`my-day${isToday ? " is-today" : ""}${past ? " is-past" : ""}`}>
                    <span className="my-day-date">
                      {shortDate(date)}
                      {isToday && <span className="my-day-today">Today</span>}
                    </span>
                    <div className="my-day-body">
                      {entries.length === 0 && <span className="muted small">Rest day</span>}
                      {entries.map((d) =>
                        d.workout_id ? (
                          <DayWorkout
                            key={`${d.day}-w`}
                            day={d}
                            date={date}
                            done={done.has(d.day)}
                            // A tick can be taken back only where a run was saved on that day.
                            doneHere={data.completions.some((c) => c.workout_id === d.workout_id && c.on === date)}
                            versions={props.versions}
                            onOpen={props.onOpen}
                            onMark={date <= data.today ? props.onMark : undefined}
                          />
                        ) : null,
                      )}
                      {entries.map((d) => d.note && <p key={`${d.day}-n`} className="my-day-note">{d.note}</p>)}
                    </div>
                  </li>
                );
              })}
            </ol>
          </details>
        );
      })}
    </section>
  );
}

function DayWorkout(props: {
  day: MyProgramDay;
  date: string;
  done: boolean;
  doneHere: boolean;
  versions: Map<string, VersionRow>;
  onOpen: (versionId: string) => void;
  onMark?: MarkDay;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const v = props.day.version_id ? props.versions.get(props.day.version_id) : undefined;
  if (!v) {
    return (
      <span className="my-day-workout is-unready">
        <strong>{props.day.workout_name ?? "Workout"}</strong>
        <span className="muted small">Not ready yet</span>
      </span>
    );
  }
  const name = (
    <>
      <span className="my-day-name">
        <strong>{v.data.name}</strong>
        <span className="muted small">{Math.round(v.total_ms / 60000)} min</span>
        {error && <span className="error small">{error}</span>}
      </span>
      <span className="my-day-go" aria-hidden>
        ›
      </span>
    </>
  );
  if (!props.onMark) {
    return (
      <button className={`my-day-workout${props.done ? " is-done" : ""}`} onClick={() => props.onOpen(v.id)}>
        <span className="my-day-check" aria-label={props.done ? "Done" : "Not done yet"}>
          {props.done ? "✓" : ""}
        </span>
        {name}
      </button>
    );
  }

  const onMark = props.onMark;
  // Done by a run saved on another day: that run has to be removed from History instead.
  const locked = props.done && !props.doneHere;
  const toggle = async () => {
    if (busy || locked) return;
    if (props.done && !window.confirm(`Mark ${v.data.name} as not done? This removes it from your History.`)) return;
    setBusy(true);
    setError(null);
    try {
      await onMark(v, props.date, !props.done);
    } catch {
      setError("Couldn’t save that. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`my-day-workout is-markable${props.done ? " is-done" : ""}${busy ? " is-busy" : ""}`}>
      <button
        className="my-day-check"
        onClick={() => void toggle()}
        disabled={busy || locked}
        aria-pressed={props.done}
        aria-label={props.done ? `${v.data.name}: done. Mark as not done` : `Mark ${v.data.name} done`}
        title={
          locked
            ? "Done on another day: remove that run from History to clear this"
            : props.done
              ? "Mark as not done"
              : "Mark as done"
        }
      >
        {props.done ? "✓" : ""}
      </button>
      <button className="my-day-open" onClick={() => props.onOpen(v.id)}>
        {name}
      </button>
    </div>
  );
}
