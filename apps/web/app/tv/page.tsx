"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  apply,
  compile,
  cueSchedule,
  cuesBetween,
  effectiveTimeline,
  elapsedMs,
  formatClock,
  newSession,
  position,
  summarize,
  type Block,
  type Command,
  type Position,
  type Segment,
  type SessionState,
  type Timeline,
  type Workout,
  type WorkoutSummary,
} from "@kaos/engine";
import { armAudio, isAudioArmed, playCue } from "@/lib/audio";
import { clearSession, loadSession, loadWorkout, saveSession } from "@/lib/storage";

const PREP_SEC = 10;
/** Re-render the screen at most this often; cues are still checked every frame. */
const RENDER_EVERY_MS = 100;
/** "Back" must be pressed twice within this window to end a workout. */
const END_CONFIRM_MS = 3000;

// LG Magic Remote and keyboard key codes.
const K = { ok: 13, space: 32, left: 37, up: 38, right: 39, down: 40, back: 461, backspace: 8, escape: 27, m: 77 };

const JUMPS = new Set<Command["type"]>(["next", "previous", "restartBlock"]);

export default function TvPage() {
  const [workout, setWorkout] = useState<Workout | null>(null);
  const [session, setSession] = useState<SessionState>(newSession);
  const [now, setNow] = useState(0);
  const [soundOn, setSoundOn] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [speed, setSpeed] = useState(1);

  const clock = useRef<() => number>(() => Date.now());
  const speedRef = useRef(1);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const lastElapsed = useRef<number | null>(null);
  const backPressedAt = useRef(0);

  // Load the saved workout, and resume a session that was running before a reload.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const s = Math.min(60, Math.max(1, Number(params.get("speed")) || 1));
    setSpeed(s);
    speedRef.current = s;
    const origin = Date.now();
    clock.current = s === 1 ? () => Date.now() : () => origin + (Date.now() - origin) * s;

    const w = loadWorkout();
    setWorkout(w);
    if (s === 1) {
      const saved = loadSession(w.id);
      if (saved && saved.status !== "ended") setSession(saved);
    }
    setNow(clock.current());
  }, []);

  const base = useMemo(() => (workout ? compile(workout, { prepSec: PREP_SEC }) : null), [workout]);
  const timeline = useMemo(
    () => (base ? effectiveTimeline(base, session.extensions) : null),
    [base, session.extensions],
  );
  const cues = useMemo(() => (timeline ? cueSchedule(timeline) : []), [timeline]);
  const summary = useMemo(() => (workout ? summarize(workout) : null), [workout]);
  const cuesRef = useRef(cues);
  cuesRef.current = cues;

  // Frame loop: play due cues every frame, re-render ~10 times a second.
  useEffect(() => {
    let raf = 0;
    let lastRender = 0;
    const frame = () => {
      const t = clock.current();
      const s = sessionRef.current;
      if (s.status === "running") {
        const e = elapsedMs(s, t);
        const last = lastElapsed.current;
        // A large gap means a reload or a stall: don't replay old cues.
        if (last !== null && e > last && e - last < 1500 * speedRef.current) {
          if (!s.muted) for (const cue of cuesBetween(cuesRef.current, last, e)) playCue(cue.kind);
        }
        lastElapsed.current = e;
      } else {
        lastElapsed.current = s.startedAt === null ? null : elapsedMs(s, t);
      }
      const real = performance.now();
      if (real - lastRender >= RENDER_EVERY_MS) {
        lastRender = real;
        setNow(t);
        setSoundOn(isAudioArmed());
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  const flash = useCallback((text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice((n) => (n === text ? null : n)), END_CONFIRM_MS);
  }, []);

  const dispatch = useCallback(
    (command: Command) => {
      if (!base || !workout) return;
      const t = clock.current();
      const result = apply(base, sessionRef.current, command, t);
      if (!result.ok) return;
      sessionRef.current = result.state;
      setSession(result.state);
      if (speed === 1) saveSession(workout.id, result.state);
      // After a skip, let the new segment's start cue play once.
      if (JUMPS.has(command.type)) lastElapsed.current = elapsedMs(result.state, t) - 1;
      setNow(t);
    },
    [base, workout, speed],
  );

  const start = useCallback(() => {
    setSoundOn(armAudio());
    void requestWakeLock();
    dispatch({ type: "start" });
  }, [dispatch]);

  const reset = useCallback(() => {
    const fresh = newSession();
    sessionRef.current = fresh;
    setSession(fresh);
    clearSession();
    lastElapsed.current = null;
  }, []);

  // Remote control and keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const code = e.keyCode;
      const s = sessionRef.current;
      const finished =
        s.status === "ended" ||
        (s.status !== "lobby" && timeline !== null && position(timeline, s, clock.current()).done);
      let handled = true;

      if (s.status === "lobby") {
        if (code === K.ok || code === K.space) start();
        else handled = false;
      } else if (finished) {
        if (code === K.ok || code === K.space || code === K.back || code === K.escape) reset();
        else handled = false;
      } else if (code === K.ok || code === K.space) {
        if (!isAudioArmed()) {
          setSoundOn(armAudio());
          flash("Sound on");
        } else {
          dispatch({ type: s.status === "paused" ? "resume" : "pause" });
        }
      } else if (code === K.right) dispatch({ type: "next" });
      else if (code === K.left) dispatch({ type: "previous" });
      else if (code === K.up) {
        dispatch({ type: "extend", sec: 30 });
        flash("+30 seconds");
      } else if (code === K.down) {
        dispatch({ type: "restartBlock" });
        flash("Block restarted");
      } else if (code === K.m) {
        dispatch({ type: "mute" });
      } else if (code === K.back || code === K.backspace || code === K.escape) {
        if (Date.now() - backPressedAt.current < END_CONFIRM_MS) dispatch({ type: "end" });
        else {
          backPressedAt.current = Date.now();
          flash("Press Back again to end the workout");
        }
      } else handled = false;

      if (handled) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dispatch, start, reset, flash, timeline]);

  // Keep the screen awake while a workout is on (where the browser supports it).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && sessionRef.current.status === "running") {
        void requestWakeLock();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  if (!workout || !timeline || !summary) return <div className="tv" />;

  const pos = position(timeline, session, now);
  const banner = speed > 1 ? `${speed}× preview` : null;

  if (session.status === "lobby") {
    return <Lobby workout={workout} summary={summary} banner={banner} onStart={start} />;
  }
  if (session.status === "ended" || pos.done || !pos.segment) {
    return <Done workout={workout} summary={summary} ended={session.status === "ended"} onReset={reset} />;
  }

  return (
    <Live
      workout={workout}
      timeline={timeline}
      pos={pos}
      segment={pos.segment}
      paused={session.status === "paused"}
      muted={session.muted}
      soundOn={soundOn}
      notice={notice}
      banner={banner}
    />
  );
}

async function requestWakeLock() {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<unknown> } };
    await nav.wakeLock?.request("screen");
  } catch {
    // Not supported or refused; turn off the TV's own screen saver instead.
  }
}

/* ---------- Views ---------- */

function Lobby(props: { workout: Workout; summary: WorkoutSummary; banner: string | null; onStart: () => void }) {
  const { workout, summary } = props;
  return (
    <div className="tv tv-lobby">
      <TopBar left={<span className="brand">KAOSMT</span>} right={props.banner} />
      <div className="lobby-body">
        <h1 className="lobby-title">{workout.name}</h1>
        <p className="lobby-meta">
          {formatClock(summary.totalMs)} total · {summary.blocks} blocks · {summary.workIntervals} intervals
        </p>
        <ol
          className="lobby-blocks"
          style={{ gridTemplateRows: `repeat(${Math.ceil(workout.blocks.length / 2)}, auto)` }}
        >
          {workout.blocks.map((b, i) => (
            <li key={b.id} style={{ borderLeftColor: b.color }}>
              <span className="lb-name">
                {i + 1}. {b.name}
              </span>
              <span className="lb-ex">{uniqueNames(b).join(" · ") || "Rest"}</span>
              <span className="lb-shape">
                {blockShape(b)}
                {b.restAfterSec ? ` + ${formatClock(b.restAfterSec * 1000)} rest` : ""}
              </span>
            </li>
          ))}
        </ol>
        {summary.equipment.length > 0 && <p className="lobby-equip">Equipment: {summary.equipment.join(", ")}</p>}
        <button className="start-btn" onClick={props.onStart} autoFocus>
          Press OK to turn on sound and start
        </button>
        <p className="keys">OK pause · ◀ ▶ skip · ▲ +30 s · ▼ restart block · Back twice to end</p>
      </div>
    </div>
  );
}

function Live(props: {
  workout: Workout;
  timeline: Timeline;
  pos: Position;
  segment: Segment;
  paused: boolean;
  muted: boolean;
  soundOn: boolean;
  notice: string | null;
  banner: string | null;
}) {
  const { workout, timeline, pos, segment } = props;
  const block = workout.blocks[segment.blockIndex];
  const final = pos.segmentRemainingMs <= 3000;
  const color = segment.kind === "rest" ? "#14b8a6" : segment.kind === "prep" ? "#6b7280" : (block?.color ?? "#e5383b");

  const classes = ["tv", `phase-${segment.kind}`, final && !props.paused ? "final" : "", props.paused ? "paused" : ""]
    .filter(Boolean)
    .join(" ");

  const right =
    segment.kind === "prep"
      ? props.banner
      : [
          props.banner,
          `Block ${segment.blockIndex + 1} of ${workout.blocks.length}`,
          segment.rounds > 1 && segment.kind === "work" ? `Round ${segment.round} of ${segment.rounds}` : null,
        ]
          .filter(Boolean)
          .join("  ·  ");

  return (
    <div className={classes} style={{ background: phaseBackground(color) }}>
      <TopBar
        left={
          <>
            <span className="brand">KAOSMT</span>
            <span className="top-name">{workout.name}</span>
          </>
        }
        right={right}
      />

      {segment.kind === "work" && <WorkView workout={workout} timeline={timeline} pos={pos} segment={segment} color={color} />}
      {segment.kind === "rest" && <RestView workout={workout} timeline={timeline} pos={pos} segment={segment} />}
      {segment.kind === "prep" && <PrepView workout={workout} pos={pos} />}

      <footer className="tv-bottom">
        <div className="stat">
          <span className="stat-label">{segment.kind === "work" ? "Block left" : "Next block in"}</span>
          <span className="stat-value">{formatClock(segment.kind === "work" ? pos.blockRemainingMs : pos.segmentRemainingMs)}</span>
        </div>
        <div className="progress">
          <div className="progress-fill" style={{ width: `${Math.min(100, pos.progress * 100).toFixed(2)}%` }} />
        </div>
        <div className="stat stat-right">
          <span className="stat-label">Workout left</span>
          <span className="stat-value">{formatClock(pos.totalRemainingMs)}</span>
        </div>
      </footer>

      {props.paused && <div className="overlay">PAUSED</div>}
      {!props.soundOn && !props.muted && <div className="warn">Sound is off · press OK to turn it on</div>}
      {props.muted && <div className="warn">Muted · press M to unmute</div>}
      {props.notice && <div className="notice">{props.notice}</div>}
    </div>
  );
}

function WorkView(props: { workout: Workout; timeline: Timeline; pos: Position; segment: Segment; color: string }) {
  const { timeline, pos, segment } = props;
  const blockSegs = timeline.segments.filter((s) => s.blockIndex === segment.blockIndex && !s.restAfterBlock);
  const blockStart = blockSegs[0]?.startMs ?? 0;

  return (
    <main className="tv-main">
      <section className="tv-now">
        <div className="block-label" style={{ color: props.color }}>
          {segment.blockName}
        </div>
        <div className="exercise" style={{ fontSize: nameSize(segment.label) }}>
          {segment.label}
        </div>
        <div className="count">{formatClock(pos.segmentRemainingMs)}</div>
        <div className="up-next">Up next · {nextLabel(pos.next, segment)}</div>
      </section>
      <aside className="tv-list">
        {blockSegs.map((s) => {
          const state = s.index === segment.index ? "active" : s.index < segment.index ? "done" : "upcoming";
          return (
            <div key={s.index} className={`row row-${state}`} style={state === "active" ? { borderLeftColor: props.color } : undefined}>
              <span className="row-time">{formatClock(s.startMs - blockStart)}</span>
              <span className="row-name">{s.kind === "rest" ? "Rest" : s.label}</span>
            </div>
          );
        })}
      </aside>
    </main>
  );
}

function RestView(props: { workout: Workout; timeline: Timeline; pos: Position; segment: Segment }) {
  const { workout, timeline, pos, segment } = props;
  const nextWork = timeline.segments.find((s) => s.index > segment.index && s.kind === "work");
  const nextBlock = nextWork ? workout.blocks[nextWork.blockIndex] : undefined;
  const sameBlock = nextWork && nextWork.blockIndex === segment.blockIndex;

  return (
    <main className="tv-main rest-main">
      <section className="tv-now">
        <div className="block-label">{sameBlock ? "Rest between rounds" : "Recovery"}</div>
        <div className="count">{formatClock(pos.segmentRemainingMs)}</div>
      </section>
      <aside className="tv-list rest-next">
        {nextBlock && nextWork ? (
          <>
            <div className="rest-next-title" style={{ color: nextBlock.color }}>
              Up next · {nextBlock.name}
              {sameBlock ? ` · round ${nextWork.round} of ${nextWork.rounds}` : ""}
            </div>
            {nextBlock.exercises.map((ex, i) => (
              <div key={i} className="row row-upcoming">
                <span className="row-time">{ex.workSec ?? nextBlock.workSec} s</span>
                <span className="row-name">{ex.name}</span>
              </div>
            ))}
            {nextBlock.rounds > 1 && !sameBlock && <div className="rest-rounds">× {nextBlock.rounds} rounds</div>}
            {equipmentOf(nextBlock).length > 0 && (
              <div className="rest-equip">Grab: {equipmentOf(nextBlock).join(", ")}</div>
            )}
          </>
        ) : (
          <div className="rest-next-title">Last stretch</div>
        )}
      </aside>
    </main>
  );
}

function PrepView(props: { workout: Workout; pos: Position }) {
  const first = props.workout.blocks[0];
  return (
    <main className="tv-main prep-main">
      <section className="tv-now">
        <div className="block-label">Get ready</div>
        <div className="count">{formatClock(props.pos.segmentRemainingMs)}</div>
        {first && (
          <div className="up-next">
            First up · {first.name}: {first.exercises[0]?.name ?? ""}
          </div>
        )}
      </section>
    </main>
  );
}

function Done(props: { workout: Workout; summary: WorkoutSummary; ended: boolean; onReset: () => void }) {
  return (
    <div className="tv tv-done">
      <TopBar left={<span className="brand">KAOSMT</span>} right={props.workout.name} />
      <div className="done-body">
        <div className="done-title">{props.ended ? "Workout ended" : "Workout complete"}</div>
        <div className="done-meta">
          {formatClock(props.summary.totalMs)} · {props.summary.workIntervals} intervals
        </div>
        <button className="start-btn" onClick={props.onReset} autoFocus>
          Press OK to go back to the start
        </button>
      </div>
    </div>
  );
}

function TopBar(props: { left: React.ReactNode; right: React.ReactNode }) {
  return (
    <header className="tv-top">
      <div className="top-left">{props.left}</div>
      <div className="top-right">{props.right}</div>
    </header>
  );
}

/* ---------- Helpers ---------- */

function uniqueNames(b: Block): string[] {
  const seen = new Set<string>();
  return b.exercises.map((e) => e.name).filter((n) => (seen.has(n) ? false : (seen.add(n), true)));
}

function blockShape(b: Block): string {
  if (b.type === "rest") return `${formatClock(b.workSec * 1000)} rest`;
  const n = b.exercises.length;
  const total = b.exercises.reduce((sum, e) => sum + (e.workSec ?? b.workSec), 0) * b.rounds + (b.restBetweenRoundsSec ?? 0) * (b.rounds - 1);
  const shape = b.exercises.some((e) => e.workSec !== undefined)
    ? `${n} exercises`
    : `${n} × ${b.workSec} s${b.rounds > 1 ? ` × ${b.rounds} rounds` : ""}`;
  return `${formatClock(total * 1000)} · ${shape}`;
}

function equipmentOf(b: Block): string[] {
  return [...new Set(b.exercises.flatMap((e) => e.equipment ?? []))];
}

function nextLabel(next: Segment | null, current: Segment): string {
  if (!next) return "Finish";
  if (next.kind === "rest") return `Rest ${formatClock(next.durationMs)}`;
  if (next.blockIndex !== current.blockIndex) return `${next.blockName}: ${next.label}`;
  return next.label;
}

/** Width of the name column, in vw (see .tv-main in globals.css). */
const NAME_COLUMN_VW = 57;
/** Average width of a bold uppercase letter, in em. Kept generous so names never clip. */
const CAP_WIDTH_EM = 0.72;

/**
 * Picks the largest font size that fits the name on one line, or on two lines
 * split at the best word break, so names like "Kettlebell American Swings"
 * are never cut off.
 */
function nameSize(name: string): string {
  const fit = (chars: number) => NAME_COLUMN_VW / (Math.max(chars, 6) * CAP_WIDTH_EM);
  const oneLine = Math.min(9, fit(name.length));

  const words = name.trim().split(/\s+/);
  let longest = name.length;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" ").length;
    const b = words.slice(i).join(" ").length;
    longest = Math.min(longest, Math.max(a, b));
  }
  const twoLines = Math.min(7, fit(longest));

  const vw = Math.max(oneLine, twoLines);
  return `min(${vw.toFixed(2)}vw, ${(vw * 1.78).toFixed(2)}vh)`;
}

function phaseBackground(hex: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return "#000";
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h!, 16));
  return `radial-gradient(ellipse at 30% 40%, rgba(${r},${g},${b},0.32), rgba(${r},${g},${b},0.08) 60%, #000 100%), #000`;
}
