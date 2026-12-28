"use client";

import type React from "react";
import {
  formatClock,
  termsIn,
  type Block,
  type Position,
  type Segment,
  type Timeline,
  type Workout,
  type WorkoutSummary,
} from "@kaos/engine";

export const KEYS_HINT = "OK pause · ◀ ▶ skip · ▲ +30 s · ▼ restart block · Red button voice · Back twice to end";

/* ---------- Views ---------- */

export function Lobby(props: {
  workout: Workout;
  summary: WorkoutSummary;
  banner: string | null;
  onStart: () => void;
  startLabel?: string;
  keysHint?: string;
  voiceOn?: boolean;
}) {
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
        {workout.glossary?.length ? (
          <p className="lobby-equip lobby-key">
            {workout.glossary.map((g) => (
              <span key={g.term}>
                <strong>{g.term}</strong> {g.meaning}
              </span>
            ))}
          </p>
        ) : null}
        <button className="start-btn" onClick={props.onStart} autoFocus>
          {props.startLabel ?? "Press OK to turn on sound and start"}
        </button>
        {props.voiceOn !== undefined && (
          <p className="lobby-voice">
            Voice countdown {props.voiceOn ? "on" : "off"} · press the red button to turn it {props.voiceOn ? "off" : "on"}
          </p>
        )}
        <p className="keys">{props.keysHint ?? KEYS_HINT}</p>
      </div>
    </div>
  );
}

export function Live(props: {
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
        <Meaning text={segment.label} workout={props.workout} />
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
            <Meaning text={nextBlock.exercises.map((e) => e.name).join("\n")} workout={workout} />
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
        {first && <Meaning text={first.exercises[0]?.name} workout={props.workout} />}
      </section>
    </main>
  );
}

export function Done(props: {
  workout: Workout;
  summary: WorkoutSummary;
  ended: boolean;
  onReset?: () => void;
  waitingText?: string;
  banner?: string | null;
}) {
  return (
    <div className="tv tv-done">
      <TopBar
        left={<span className="brand">KAOSMT</span>}
        right={props.banner ? `${props.banner}  ·  ${props.workout.name}` : props.workout.name}
      />
      <div className="done-body">
        <div className="done-title">{props.ended ? "Workout ended" : "Workout complete"}</div>
        <div className="done-meta">
          {formatClock(props.summary.totalMs)} · {props.summary.workIntervals} intervals
        </div>
        {props.onReset ? (
          <button className="start-btn" onClick={props.onReset} autoFocus>
            Press OK to go back to the start
          </button>
        ) : (
          <p className="keys">{props.waitingText ?? "Waiting for the next workout"}</p>
        )}
      </div>
    </div>
  );
}

export function TopBar(props: { left: React.ReactNode; right: React.ReactNode }) {
  return (
    <header className="tv-top">
      <div className="top-left">{props.left}</div>
      <div className="top-right">{props.right}</div>
    </header>
  );
}

/** What the abbreviations in a name mean, e.g. "SDHP · Sumo deadlift high pull". */
export function Meaning(props: { text: string | undefined; workout: Workout; className?: string }) {
  const terms = termsIn(props.text, props.workout.glossary);
  if (terms.length === 0) return null;
  return (
    <div className={props.className ?? "meaning"}>
      {terms.map((g) => (
        <span key={g.term}>
          <strong>{g.term}</strong> {g.meaning}
        </span>
      ))}
    </div>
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

export function phaseBackground(hex: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return "#000";
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h!, 16));
  return `radial-gradient(ellipse at 30% 40%, rgba(${r},${g},${b},0.32), rgba(${r},${g},${b},0.08) 60%, #000 100%), #000`;
}
