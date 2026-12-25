"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  apply,
  compile,
  cueSchedule,
  formatClock,
  liveTimeline,
  position,
  summarize,
  type Command,
  type Segment,
  type SessionState,
  type Workout,
} from "@kaos/engine";
import { armAudio } from "@/lib/audio";
import { clipKey, isImageClip } from "@/lib/clips";
import { useWakeLock } from "@/lib/live";
import { PREP_SEC } from "@/components/tv/TvPlayer";
import { usePlayerLoop } from "@/components/tv/usePlayerLoop";
import { Meaning } from "@/components/tv/views";

/** "End" must be tapped twice within this window. */
const END_CONFIRM_MS = 3000;

export type SoloPlayerProps = {
  workout: Workout;
  session: SessionState;
  clock: () => number;
  speed?: number;
  /** Clip object URLs by lower-cased exercise name, with the original path for the file type. */
  clips: Record<string, { url: string; path: string }>;
  commit: (command: Command, next: SessionState) => void;
  /** What happened to the history entry, shown on the finish screen. */
  saveText: string | null;
  onExit: () => void;
};

/** The member's player: the TV layout made for one phone, with demo clips. */
export function SoloPlayer(props: SoloPlayerProps) {
  const { workout, session, clock, commit } = props;
  const speed = props.speed ?? 1;
  const base = useMemo(() => compile(workout, { prepSec: PREP_SEC }), [workout]);
  const timeline = useMemo(() => liveTimeline(base, session), [base, session.extensions, session.insertedRests]);
  const cues = useMemo(() => cueSchedule(timeline), [timeline]);
  const summary = useMemo(() => summarize(workout), [workout]);
  const { now, setNow, soundOn, setSoundOn, sessionRef, clockRef } = usePlayerLoop({ session, clock, cues, speed });
  const [confirmEnd, setConfirmEnd] = useState(false);
  const endTimer = useRef(0);

  useWakeLock(session.status === "running" || session.status === "paused");

  const dispatch = useCallback(
    (command: Command) => {
      const t = clockRef.current();
      const result = apply(base, sessionRef.current, command, t);
      if (!result.ok) return;
      sessionRef.current = result.state;
      commit(command, result.state);
      setNow(t);
    },
    [base, commit, clockRef, sessionRef, setNow],
  );

  const start = () => {
    setSoundOn(armAudio());
    dispatch({ type: "start" });
  };
  const end = () => {
    if (!confirmEnd) {
      setConfirmEnd(true);
      window.clearTimeout(endTimer.current);
      endTimer.current = window.setTimeout(() => setConfirmEnd(false), END_CONFIRM_MS);
      return;
    }
    dispatch({ type: "end" });
  };

  const clipFor = (name: string | undefined) => (name ? props.clips[clipKey(name)] : undefined);
  const pos = position(timeline, session, now);

  if (session.status === "lobby") {
    return (
      <main className="solo solo-lobby">
        <button className="link-btn" onClick={props.onExit}>
          ← Workouts
        </button>
        <h1>{workout.name}</h1>
        <p className="solo-total">{formatClock(summary.totalMs)}</p>
        <p className="muted">
          {summary.workIntervals} intervals · {workout.blocks.filter((b) => b.type !== "rest").length} blocks
          {Object.keys(props.clips).length ? " · demo clips ready" : ""}
        </p>
        {workout.glossary?.length ? (
          <dl className="glossary solo-key">
            {workout.glossary.map((g) => (
              <div key={g.term}>
                <dt>{g.term}</dt>
                <dd>{g.meaning}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        <p className="muted small">Turn your volume up: a bell starts each move, beeps count down the last seconds.</p>
        <button className="btn wide solo-go" onClick={start}>
          Start
        </button>
      </main>
    );
  }

  if (session.status === "ended" || pos.done || !pos.segment) {
    return (
      <main className="solo solo-done">
        <p className="brand">KAOSMT</p>
        <h1>{session.status === "ended" ? "Workout stopped" : "Workout complete"}</h1>
        <p className="solo-total">{workout.name}</p>
        {props.saveText && <p className="muted">{props.saveText}</p>}
        <button className="btn wide" onClick={props.onExit}>
          Back to workouts
        </button>
      </main>
    );
  }

  const seg = pos.segment;
  const exercise = exerciseOf(workout, seg);
  const upcoming = seg.kind === "work" ? null : nextWork(timeline.segments, seg);
  const shown = seg.kind === "work" ? exercise?.name : upcoming ? exerciseOf(workout, upcoming)?.name : undefined;
  const clip = clipFor(shown);
  const paused = session.status === "paused";
  const nextText = pos.next
    ? pos.next.kind === "work"
      ? pos.next.label
      : `Rest ${formatClock(pos.next.durationMs)}`
    : "Finish";

  return (
    <main className={`solo phase-${seg.kind}${paused ? " is-paused" : ""}`}>
      <div className="solo-stage">
        <div className="solo-side">
          <div className="solo-status">
            <div className="solo-status-block">{seg.blockIndex >= 0 ? seg.blockName : "Get ready"}</div>
            <div className="solo-status-row">
              <span>{seg.rounds > 1 && seg.kind === "work" ? `Round ${seg.round} of ${seg.rounds}` : ""}</span>
              <span>{formatClock(pos.totalRemainingMs)} left</span>
            </div>
            <div className="solo-progress">
              <div style={{ width: `${Math.round(pos.progress * 1000) / 10}%` }} />
            </div>
          </div>

          <div className="solo-clip">
            {clip ? (
              isImageClip(clip.path) ? (
                <img src={clip.url} alt={`How to do ${shown}`} />
              ) : (
                <video key={clip.url} src={clip.url} autoPlay loop muted playsInline aria-label={`How to do ${shown}`} />
              )
            ) : (
              <div className="solo-clip-none">{shown ?? ""}</div>
            )}
            {seg.kind !== "work" && shown && <div className="solo-clip-tag">Next: {shown}</div>}
          </div>
        </div>

        <div className="solo-now">
          <div className="solo-label">{seg.kind === "work" ? seg.label : seg.kind === "prep" ? "Get ready" : "Rest"}</div>
          {exercise?.swappedFrom && seg.kind === "work" && <div className="muted small">instead of {exercise.swappedFrom}</div>}
          <Meaning text={seg.kind === "work" ? seg.label : shown} workout={workout} className="meaning solo-meaning" />
          <div className="solo-clock" aria-live="off">
            {formatClock(pos.segmentRemainingMs)}
          </div>
        </div>

        <div className="solo-next">
          <span className="solo-next-label">{pos.next ? "Up next" : "Last one"}</span>
          {nextText}
        </div>
      </div>
      {!soundOn && !session.muted && (
        <button className="pill warn solo-sound" onClick={() => setSoundOn(armAudio())}>
          Sound is off · tap to turn it on
        </button>
      )}

      <div className="solo-controls">
        <button className="solo-btn" onClick={() => dispatch({ type: "previous" })} aria-label="Back">
          ◀
        </button>
        <button className="solo-btn main" onClick={() => dispatch({ type: paused ? "resume" : "pause" })}>
          {paused ? "Resume" : "Pause"}
        </button>
        <button className="solo-btn" onClick={() => dispatch({ type: "next" })} aria-label="Skip">
          ▶
        </button>
      </div>
      <div className="solo-secondary">
        <button className="link-btn" onClick={() => dispatch({ type: "extend", sec: 30 })}>
          +30 s
        </button>
        <button className={`link-btn${confirmEnd ? " danger" : ""}`} onClick={end}>
          {confirmEnd ? "Tap again to end" : "End workout"}
        </button>
      </div>
    </main>
  );
}

function exerciseOf(workout: Workout, seg: Segment) {
  if (seg.kind !== "work" || seg.blockIndex < 0 || seg.exerciseIndex < 0) return undefined;
  return workout.blocks[seg.blockIndex]?.exercises[seg.exerciseIndex];
}

function nextWork(segments: Segment[], from: Segment): Segment | null {
  for (let i = from.index + 1; i < segments.length; i++) if (segments[i]!.kind === "work") return segments[i]!;
  return null;
}
