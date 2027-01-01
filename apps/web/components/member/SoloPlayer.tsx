"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  apply,
  compile,
  cueSchedule,
  voiceSchedule,
  formatClock,
  liveTimeline,
  position,
  summarize,
  type Command,
  type Segment,
  type SessionState,
  type Workout,
} from "@kaos/engine";
import { armAudio, isAudioArmed } from "@/lib/audio";
import { currentLayout } from "@/lib/layout";
import { isVoiceEnabled, setVoiceEnabled } from "@/lib/voice";
import { clipKey, isImageClip } from "@/lib/clips";
import { useWakeLock } from "@/lib/live";
import { PREP_SEC, TV_KEYS as K } from "@/components/tv/TvPlayer";
import { usePlayerLoop } from "@/components/tv/usePlayerLoop";
import { Meaning } from "@/components/tv/views";
import { Logo } from "@/components/brand/Logo";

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

/**
 * The member's player, with demo clips. Phones get a stacked layout; TVs
 * (see lib/layout) get a wide one driven by the remote, styled from
 * <html data-layout="tv">.
 */
export function SoloPlayer(props: SoloPlayerProps) {
  const { workout, session, clock, commit } = props;
  const speed = props.speed ?? 1;
  const base = useMemo(() => compile(workout, { prepSec: PREP_SEC }), [workout]);
  const timeline = useMemo(() => liveTimeline(base, session), [base, session.extensions, session.insertedRests]);
  const cues = useMemo(() => cueSchedule(timeline), [timeline]);
  const voice = useMemo(() => voiceSchedule(timeline), [timeline]);
  const summary = useMemo(() => summarize(workout), [workout]);
  const { now, setNow, soundOn, setSoundOn, sessionRef, clockRef } = usePlayerLoop({ session, clock, cues, voice, speed });
  const [confirmEnd, setConfirmEnd] = useState(false);
  // Read after mount: the server render can't see this phone's setting.
  const [voiceOn, setVoiceOn] = useState(true);
  useEffect(() => setVoiceOn(isVoiceEnabled()), []);
  const toggleVoice = () => {
    setVoiceEnabled(!voiceOn);
    setVoiceOn(!voiceOn);
  };
  const voiceButton = (
    <button className={`solo-ghost solo-voice${voiceOn ? " on" : ""}`} onClick={toggleVoice} aria-pressed={voiceOn}>
      Voice {voiceOn ? "on" : "off"}
    </button>
  );
  const endTimer = useRef(0);
  // Which layout the head script chose; read after mount, like the voice setting.
  const [tv, setTv] = useState(false);
  useEffect(() => setTv(currentLayout() === "tv"), []);
  useRingFit(!tv);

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

  // TV remote and keyboard: OK pause, ◀ ▶ skip, ▲ +30 s, ▼ restart block,
  // red button (or V) voice, Back twice to end.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    const code = e.keyCode;
    const s = sessionRef.current;
    const isOk = code === K.ok || code === K.space;
    const isBack = code === K.back || code === K.backspace || code === K.escape;
    let handled = true;

    if (code === K.v || code === K.red) toggleVoice();
    else if (s.status === "lobby") {
      if (isOk) start();
      else if (isBack) props.onExit();
      else handled = false;
    } else if (s.status === "ended" || position(timeline, s, clockRef.current()).done) {
      if (isOk || isBack) props.onExit();
      else handled = false;
    } else if (isOk) {
      if (!isAudioArmed()) setSoundOn(armAudio());
      else dispatch({ type: s.status === "paused" ? "resume" : "pause" });
    } else if (code === K.left) dispatch({ type: "previous" });
    else if (code === K.right) dispatch({ type: "next" });
    else if (code === K.up) dispatch({ type: "extend", sec: 30 });
    else if (code === K.down) dispatch({ type: "restartBlock" });
    else if (isBack) end();
    else handled = false;

    // Also stops OK from clicking the focused button a second time.
    if (handled) e.preventDefault();
  };
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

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
        <p className="muted small">
          Turn your volume up: a bell starts each move
          {voiceOn ? ", and a voice counts you in and calls half way and the last 10 seconds." : ", and beeps count down the last seconds."}
        </p>
        {voiceButton}
        <button className="btn wide solo-go" onClick={start} ref={tv ? focusOnTv : undefined}>
          {tv ? "Press OK to start" : "Start"}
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
        <button className="btn wide" onClick={props.onExit} ref={tv ? focusOnTv : undefined}>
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
      : "Rest"
    : "Finish";
  const segDone = seg.durationMs > 0 ? Math.min(1, Math.max(0, 1 - pos.segmentRemainingMs / seg.durationMs)) : 0;
  const phase = paused ? "Paused" : seg.kind === "work" ? "Work" : seg.kind === "rest" ? "Rest" : "Get ready";
  // The phase pill already says "Get ready" or "Rest", so the title says what comes of it.
  const title = seg.kind === "work" ? seg.label : seg.kind === "prep" ? (shown ?? "Get ready") : "Recover";

  return (
    <main className={`solo solo-play phase-${seg.kind}${paused ? " is-paused" : ""}`}>
      <header className="glass solo-titlebar">
        <span className="solo-brand">
          <Logo size={30} className="solo-logo" />
          <span className="solo-brand-name">KAOS</span>
        </span>
        <span className="solo-title" title={workout.name}>
          {workout.name}
        </span>
      </header>

      <div className={`solo-stage${clip ? " has-clip" : tv ? " has-list" : ""}`}>
        <div className="glass solo-status">
          <div className="solo-status-top">
            <span className="solo-chip">{seg.blockIndex >= 0 ? seg.blockName : "Warm-up"}</span>
            {seg.rounds > 1 && seg.kind === "work" && (
              <span className="solo-mono" aria-label={`Round ${seg.round} of ${seg.rounds}`}>
                R{seg.round}/{seg.rounds}
              </span>
            )}
            <span className="solo-status-total">
              <span className="solo-mono solo-total-left">{formatClock(pos.totalRemainingMs)}</span>
              <span className="solo-caption">left</span>
            </span>
          </div>
          <div className="solo-progress" role="progressbar" aria-valuenow={Math.round(pos.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${Math.round(pos.progress * 1000) / 10}%` }} />
          </div>
        </div>

        <div className="glass solo-now">
          <div className="solo-phase">
            <span className="solo-dot" />
            {phase}
          </div>
          <div className="solo-label">{title}</div>
          {exercise?.swappedFrom && seg.kind === "work" && <div className="solo-caption solo-swap">instead of {exercise.swappedFrom}</div>}
          <Meaning text={seg.kind === "work" ? seg.label : shown} workout={workout} className="meaning solo-meaning" />
          <div className="solo-ring">
            <svg viewBox="0 0 100 100" aria-hidden="true">
              <defs>
                <linearGradient id="solo-ring-grad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" className="solo-ring-a" />
                  <stop offset="100%" className="solo-ring-b" />
                </linearGradient>
              </defs>
              <circle className="solo-ring-track" cx="50" cy="50" r="45" />
              <circle
                className="solo-ring-bar"
                cx="50"
                cy="50"
                r="45"
                pathLength={100}
                strokeDasharray="100"
                strokeDashoffset={100 - segDone * 100}
              />
            </svg>
            <div className="solo-clock" aria-live="off">
              {formatClock(pos.segmentRemainingMs)}
            </div>
          </div>
        </div>

        {clip && (
          <div className="glass solo-clip">
            {isImageClip(clip.path) ? (
              <img src={clip.url} alt={`How to do ${shown}`} />
            ) : (
              <video key={clip.url} src={clip.url} autoPlay loop muted playsInline aria-label={`How to do ${shown}`} />
            )}
            {seg.kind !== "work" && shown && <div className="solo-clip-tag">Next · {shown}</div>}
          </div>
        )}

        {tv && !clip && <BlockList segments={timeline.segments} current={seg} upcoming={upcoming} />}

        <div className="glass solo-next">
          <div className="solo-next-text">
            <span className="solo-caption">{pos.next ? "Up next" : "Last one"}</span>
            <span className="solo-next-name">{nextText}</span>
          </div>
          {pos.next && <span className="solo-mono solo-next-time">{formatClock(pos.next.durationMs)}</span>}
        </div>
      </div>

      {!soundOn && !session.muted && (
        <button className="pill warn solo-sound" onClick={() => setSoundOn(armAudio())}>
          Sound is off · {tv ? "press OK" : "tap"} to turn it on
        </button>
      )}

      <div className="solo-controls">
        <button className="solo-btn" onClick={() => dispatch({ type: "previous" })} aria-label="Back">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 5h2v14H6zM20 5v14L9 12z" />
          </svg>
        </button>
        <button className="solo-btn main" onClick={() => dispatch({ type: paused ? "resume" : "pause" })}>
          {paused ? "Resume" : "Pause"}
        </button>
        <button className="solo-btn" onClick={() => dispatch({ type: "next" })} aria-label="Skip">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M16 5h2v14h-2zM4 5v14l11-7z" />
          </svg>
        </button>
      </div>
      <div className="solo-secondary">
        <button className="solo-ghost" onClick={() => dispatch({ type: "extend", sec: 30 })}>
          +30 s
        </button>
        {voiceButton}
        <button className={`solo-ghost${confirmEnd ? " danger" : ""}`} onClick={end}>
          {confirmEnd ? "Tap again to end" : "End workout"}
        </button>
      </div>
      {tv && (
        <p className={`solo-keys${confirmEnd ? " confirm" : ""}`}>
          {confirmEnd
            ? "Press Back again to end the workout"
            : `OK ${paused ? "resume" : "pause"} · ◀ ▶ skip · ▲ +30 s · ▼ restart block · Red button voice ${voiceOn ? "off" : "on"} · Back twice to end`}
        </p>
      )}
    </main>
  );
}

/** TV only, when there's no demo clip: the moves in this block (or the next, during prep or rest). */
function BlockList(props: { segments: Segment[]; current: Segment; upcoming: Segment | null }) {
  const anchor = props.current.kind === "work" ? props.current : props.upcoming;
  if (!anchor) return null;
  const rows = props.segments.filter((s) => s.blockIndex === anchor.blockIndex && !s.restAfterBlock);
  const blockStart = rows[0]?.startMs ?? 0;
  const active = rows.findIndex((s) => s.index === props.current.index);
  // Keep the current move in view: start a couple of rows above it.
  const first = Math.max(0, Math.min(active - 2, rows.length - 7));
  return (
    <div className="glass solo-blocklist">
      <div className="solo-caption">{props.current.kind === "work" ? "This block" : "Next block"} · {anchor.blockName}</div>
      <ol>
        {rows.slice(first, first + 7).map((s) => {
          const state = s.index === props.current.index ? "active" : s.index < props.current.index ? "done" : "upcoming";
          return (
            <li key={s.index} className={`solo-row ${state}`}>
              <span className="solo-mono">{formatClock(s.startMs - blockStart)}</span>
              <span className="solo-row-name">{s.kind === "rest" ? "Rest" : s.label}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** On a TV the remote's OK should press the main button straight away. */
function focusOnTv(el: HTMLButtonElement | null) {
  el?.focus();
}

function exerciseOf(workout: Workout, seg: Segment) {
  if (seg.kind !== "work" || seg.blockIndex < 0 || seg.exerciseIndex < 0) return undefined;
  return workout.blocks[seg.blockIndex]?.exercises[seg.exerciseIndex];
}

function nextWork(segments: Segment[], from: Segment): Segment | null {
  for (let i = from.index + 1; i < segments.length; i++) if (segments[i]!.kind === "work") return segments[i]!;
  return null;
}

/** The smallest the phone's clock ring gets, in pixels. */
const MIN_RING_PX = 130;

/**
 * On a phone, shrinks the clock ring just enough that the whole timer fits on
 * the screen when a long workout title or move name takes extra lines. It
 * measures again only when the title, the move or the screen size changes.
 */
function useRingFit(enabled: boolean) {
  const last = useRef("");
  useLayoutEffect(() => {
    const main = document.querySelector<HTMLElement>(".solo-play");
    const ring = main?.querySelector<HTMLElement>(".solo-ring");
    if (!enabled || !main || !ring) return;
    const text = (sel: string) => main.querySelector(sel)?.textContent ?? "";
    const key = [text(".solo-title"), text(".solo-label"), text(".solo-meaning"), window.innerWidth, window.innerHeight].join("|");
    if (key === last.current) return;
    last.current = key;
    main.style.removeProperty("--ring-fit");
    const over = document.documentElement.scrollHeight - window.innerHeight;
    if (over <= 0) return;
    const natural = ring.getBoundingClientRect().width;
    main.style.setProperty("--ring-fit", `${Math.max(MIN_RING_PX, Math.floor(natural - over))}px`);
  });
  useEffect(() => {
    if (!enabled) return;
    const onResize = () => {
      last.current = "";
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [enabled]);
}
