"use client";

import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  compile,
  formatClock,
  liveTimeline,
  position,
  summarize,
  type Command,
  type Workout,
} from "@kaos/engine";
import { hasSupabase, supabase } from "@/lib/supabase";
import { syncServerClock } from "@/lib/serverClock";
import { GYM_ID, errorText, type Role, type Room, type SessionRow } from "@/lib/db";
import { summarizeTvs, useRoomDisplays, useRoomSession, useWakeLock, type Link as LinkState, type TvSummary } from "@/lib/live";
import { PREP_SEC } from "@/components/tv/TvPlayer";
import { phaseBackground } from "@/components/tv/views";
import { MenuButton } from "@/components/nav/AppShell";
import { Logo } from "@/components/brand/Logo";

type Load = "loading" | "signed-out" | "no-access" | "ready";

type TodayWorkout = {
  id: string;
  name: string;
  pinned: boolean;
  updated_at: string;
  versionId: string;
  version: number;
  totalMs: number;
};

const ROOM_KEY = "kaos.remote.room";
const RECENT_COUNT = 8;
/** Hold End this long to end the workout. */
const END_HOLD_MS = 1200;

/**
 * The coach's phone during class: pick a room and a workout, start it, then
 * pause, skip and add time one-handed, with the TV mirrored on screen.
 */
export default function RemotePage() {
  const db = useMemo(() => (hasSupabase() ? supabase() : null), []);
  const [load, setLoad] = useState<Load>("loading");
  const [rooms, setRooms] = useState<Room[]>([]);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [workouts, setWorkouts] = useState<TodayWorkout[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  /** Picking another workout while one waits in the TV's lobby. */
  const [picking, setPicking] = useState(false);
  const clock = useRef<() => number>(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!db) {
      setLoad("signed-out");
      return;
    }
    void (async () => {
      const { data } = await db.auth.getSession();
      const u = data.session?.user;
      if (!u || u.is_anonymous) {
        setLoad("signed-out");
        return;
      }
      const m = await db.from("organization_members").select("role, status").eq("organization_id", GYM_ID).eq("user_id", u.id).maybeSingle();
      const role = m.data?.status === "active" ? (m.data.role as Role) : null;
      if (role !== "admin" && role !== "coach") {
        setLoad("no-access");
        return;
      }
      clock.current = (await syncServerClock(db)).now;
      const [r, w] = await Promise.all([
        db.from("rooms").select("*").eq("organization_id", GYM_ID).order("created_at"),
        db
          .from("workouts")
          .select("id, name, pinned, updated_at, current_version, workout_versions(id, version, total_ms)")
          .eq("organization_id", GYM_ID)
          .eq("audience", "class")
          .is("archived_at", null)
          .not("current_version", "is", null)
          .order("updated_at", { ascending: false }),
      ]);
      const roomList = (r.data ?? []) as Room[];
      setRooms(roomList);
      type Raw = {
        id: string;
        name: string;
        pinned: boolean;
        updated_at: string;
        current_version: number;
        workout_versions: { id: string; version: number; total_ms: number }[];
      };
      setWorkouts(
        ((w.data ?? []) as Raw[]).flatMap((x) => {
          const v = x.workout_versions.find((v) => v.version === x.current_version);
          return v ? [{ id: x.id, name: x.name, pinned: x.pinned, updated_at: x.updated_at, versionId: v.id, version: v.version, totalMs: v.total_ms }] : [];
        }),
      );
      const wanted = new URLSearchParams(window.location.search).get("room") ?? localStorage.getItem(ROOM_KEY);
      setRoomId(roomList.find((x) => x.id === wanted)?.id ?? roomList[0]?.id ?? null);
      setLoad("ready");
    })();
  }, [db]);

  // Re-sync the clock now and then; phone clocks drift too.
  useEffect(() => {
    if (!db || load !== "ready") return;
    const t = window.setInterval(() => void syncServerClock(db).then((c) => (clock.current = c.now)), 5 * 60_000);
    return () => window.clearInterval(t);
  }, [db, load]);

  const now$ = useCallback(() => clock.current(), []);
  const displays = useRoomDisplays(db, load === "ready" ? roomId : null);
  const displayIds = useMemo(() => displays.map((d) => d.id), [displays]);
  const room = useRoomSession(db, load === "ready" ? roomId : null, now$, displayIds);

  const { session, workout } = room;
  const live = !!session && !!workout && (session.status === "running" || session.status === "paused");
  useWakeLock(live);

  // Tick: smooth while the countdown shows, slow otherwise.
  useEffect(() => {
    const t = window.setInterval(() => setNow(clock.current()), live ? 200 : 2000);
    return () => window.clearInterval(t);
  }, [live]);

  const chooseRoom = (id: string) => {
    setRoomId(id);
    localStorage.setItem(ROOM_KEY, id);
    setMsg(null);
  };

  const send = useCallback(
    async (command: Command) => {
      navigator.vibrate?.(12);
      setMsg(null);
      const r = await room.send(command);
      if (!r.ok) setMsg(r.message);
    },
    [room],
  );

  if (load === "loading") return <main className="remote" />;
  if (load === "signed-out") {
    return (
      <main className="page narrow">
        <p className="brand">KAOSMT</p>
        <h1>Coach remote</h1>
        <p className="muted">Sign in once on this phone. It stays signed in, so there’s no login during class.</p>
        <p>
          <Link className="btn" href="/login?next=/remote">
            Sign in
          </Link>
        </p>
      </main>
    );
  }
  if (load === "no-access") {
    return (
      <main className="page narrow">
        <p className="brand">KAOSMT</p>
        <h1>Coach remote</h1>
        <p>This account isn’t a coach account. Ask a KAOSMT admin to add you.</p>
      </main>
    );
  }

  const roomName = rooms.find((r) => r.id === roomId)?.name ?? "";
  const tvs = summarizeTvs(displays, now);
  const status = <StatusLine link={room.link} tvs={tvs} direct={room.direct} tvCount={displays.length} />;

  if (rooms.length === 0) {
    return (
      <main className="page narrow">
        <p className="brand">KAOSMT</p>
        <h1>No rooms yet</h1>
        <p>An admin adds rooms and pairs TVs on the coach page.</p>
        <Link className="btn" href="/coach">
          Coach page
        </Link>
      </main>
    );
  }

  if (session && workout && session.status !== "ended" && !(picking && session.status === "lobby")) {
    return (
      <LiveRemote
        session={session}
        workout={workout}
        now={now}
        roomName={roomName}
        status={status}
        msg={msg}
        onCommand={(c) => void send(c)}
        onChange={() => {
          setMsg(null);
          if (session.status === "lobby") {
            // The TV keeps showing this lobby until another workout is picked.
            setPicking(true);
            return;
          }
          // Finished: close it on the TV, then pick the next one.
          void room.send({ type: "end" }).then(() => room.refresh());
        }}
      />
    );
  }

  return (
    <Today
      rooms={rooms}
      roomId={roomId}
      onRoom={chooseRoom}
      status={status}
      workouts={workouts}
      lastFinished={session?.status === "ended" && workout ? workout.name : null}
      waiting={picking && session?.status === "lobby" && workout ? workout.name : null}
      onBack={() => setPicking(false)}
      msg={msg}
      onPick={async (w) => {
        setMsg(null);
        try {
          await room.load(w.versionId);
          setPicking(false);
          navigator.vibrate?.(12);
        } catch (e) {
          setMsg(errorText(e));
        }
      }}
    />
  );
}

function StatusLine(props: { link: LinkState; tvs: TvSummary; direct: number; tvCount: number }) {
  const online = props.link === "live";
  const linkText =
    props.link === "live" ? "Internet" : props.link === "connecting" ? "Connecting…" : props.link === "reconnecting" ? "Reconnecting…" : "No internet";
  const linkTone = online ? "ok" : props.link === "offline" ? "bad" : "warn";
  // The direct link is what keeps control when the internet drops.
  const wifiText =
    props.direct > 0
      ? props.tvCount > 1
        ? `Wi-Fi link to ${props.direct} of ${props.tvCount} TVs`
        : "Wi-Fi link to TV"
      : online
        ? "No Wi-Fi link yet"
        : "No Wi-Fi link";
  const wifiTone = props.direct > 0 ? "ok" : online ? "" : "bad";
  return (
    <div className="status-line" role="status">
      <span className={`pill ${linkTone}`}>{linkText}</span>
      <span className={`pill ${wifiTone}`}>{wifiText}</span>
      {/* TV heartbeats need the internet; with only the Wi-Fi link, say what we know. */}
      {online || props.direct === 0 ? (
        <span className={`pill ${props.tvs.tone}`}>{props.tvs.text}</span>
      ) : (
        <span className="pill ok">Controlling the TV over Wi-Fi</span>
      )}
    </div>
  );
}

function Today(props: {
  rooms: Room[];
  roomId: string | null;
  onRoom: (id: string) => void;
  status: React.ReactNode;
  workouts: TodayWorkout[];
  lastFinished: string | null;
  /** The workout still waiting in the TV's lobby, if the coach came here to change it. */
  waiting: string | null;
  onBack: () => void;
  msg: string | null;
  onPick: (w: TodayWorkout) => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const pinned = props.workouts.filter((w) => w.pinned);
  const recent = props.workouts.filter((w) => !w.pinned).slice(0, RECENT_COUNT);

  const row = (w: TodayWorkout) => (
    <li key={w.id}>
      <button
        className="today-workout"
        disabled={busy !== null}
        onClick={async () => {
          setBusy(w.id);
          await props.onPick(w);
          setBusy(null);
        }}
      >
        <span className="tw-name">
          {w.pinned && <span aria-label="Pinned">★ </span>}
          {w.name}
        </span>
        <span className="tw-meta">
          {busy === w.id ? "Loading…" : `${formatClock(w.totalMs)} · version ${w.version}`}
        </span>
      </button>
    </li>
  );

  return (
    <main className="remote today">
      <header className="remote-head">
        <MenuButton active="/remote" />
        <Link className="brand head-brand" href="/coach">
          <Logo size={28} />
        </Link>
        {props.rooms.length > 1 ? (
          <select aria-label="Room" value={props.roomId ?? ""} onChange={(e) => props.onRoom(e.target.value)}>
            {props.rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        ) : (
          <strong>{props.rooms[0]?.name}</strong>
        )}
      </header>
      {props.status}
      {props.lastFinished && <p className="muted">Finished: {props.lastFinished}. Pick the next workout.</p>}
      {props.waiting && (
        <button className="btn secondary wide" onClick={props.onBack}>
          ◀ Keep “{props.waiting}”
        </button>
      )}
      {props.msg && <p className="error">{props.msg}</p>}

      <h2>Pick a workout</h2>
      {props.workouts.length === 0 && (
        <p className="muted">
          No published class workouts yet. <Link href="/builder">Build one</Link>.
        </p>
      )}
      {pinned.length > 0 && (
        <>
          <h3>Pinned</h3>
          <ul className="today-list">{pinned.map(row)}</ul>
        </>
      )}
      {recent.length > 0 && (
        <>
          <h3>Recent</h3>
          <ul className="today-list">{recent.map(row)}</ul>
        </>
      )}
      <p className="muted small">Pin workouts on the coach page to keep them at the top.</p>
    </main>
  );
}

function LiveRemote(props: {
  session: SessionRow;
  workout: Workout;
  now: number;
  roomName: string;
  status: React.ReactNode;
  msg: string | null;
  onCommand: (c: Command) => void;
  onChange: () => void;
}) {
  const { session, workout, now, onCommand } = props;
  const [more, setMore] = useState(false);
  const base = useMemo(() => compile(workout, { prepSec: PREP_SEC }), [workout]);
  const timeline = useMemo(() => liveTimeline(base, session.state), [base, session.state]);
  const summary = useMemo(() => summarize(workout), [workout]);
  const state = session.state;
  const pos = position(timeline, state, now);
  const paused = state.status === "paused";

  const head = (
    <header className="remote-head">
      <MenuButton active="/remote" />
      <Logo size={28} />
      <strong>{props.roomName}</strong>
    </header>
  );

  // Lobby: the workout is on the TV, waiting to start.
  if (state.status === "lobby") {
    return (
      <main className="remote">
        {head}
        {props.status}
        <div className="mirror lobby-mirror">
          <div className="m-label">{workout.name}</div>
          <div className="m-meta">
            {formatClock(summary.totalMs)} · {workout.blocks.length} blocks · {summary.workIntervals} intervals
          </div>
          {summary.equipment.length > 0 && <div className="m-meta">Equipment: {summary.equipment.join(", ")}</div>}
        </div>
        {props.msg && <p className="error">{props.msg}</p>}
        <button className="big-btn go" onClick={() => onCommand({ type: "start" })}>
          Start
        </button>
        <button className="btn secondary wide" onClick={props.onChange}>
          Change workout
        </button>
      </main>
    );
  }

  // Finished: the timeline ran out.
  if (pos.done || !pos.segment) {
    return (
      <main className="remote">
        {head}
        {props.status}
        <div className="mirror">
          <div className="m-label">Finished</div>
          <div className="m-meta">
            {workout.name} · {formatClock(timeline.totalMs)}
          </div>
        </div>
        <button className="big-btn go" onClick={props.onChange}>
          Next workout
        </button>
      </main>
    );
  }

  const seg = pos.segment;
  const block = workout.blocks[seg.blockIndex];
  const color = seg.kind === "rest" ? "#14b8a6" : seg.kind === "prep" ? "#6b7280" : (block?.color ?? "#e5383b");
  const label = seg.kind === "work" ? seg.label : seg.kind === "rest" ? "Rest" : "Get ready";
  const next = pos.next;
  const nextLabel = next ? (next.kind === "work" ? next.label : next.kind === "rest" ? "Rest" : "Get ready") : "Finish";
  const final = pos.segmentRemainingMs <= 3000 && !paused;

  return (
    <main className="remote live">
      {head}
      {props.status}
      <div className={final ? "mirror final" : "mirror"} style={{ background: phaseBackground(color) }} aria-live="polite">
        <div className="m-top">
          {seg.kind === "prep"
            ? "Starting"
            : `${seg.blockName}${seg.rounds > 1 && seg.kind === "work" ? ` · round ${seg.round} of ${seg.rounds}` : ""}`}
          {state.muted && " · muted"}
        </div>
        <div className="m-label">{label}</div>
        <div className="m-clock">{paused ? "Paused" : formatClock(pos.segmentRemainingMs)}</div>
        {paused && <div className="m-meta">{formatClock(pos.segmentRemainingMs)} left in this part</div>}
        <div className="m-next">Up next: {nextLabel}</div>
        <div className="m-progress" aria-hidden>
          <span style={{ width: `${Math.round(pos.progress * 1000) / 10}%` }} />
        </div>
        <div className="m-meta">{formatClock(pos.totalRemainingMs)} left in the workout</div>
      </div>

      {props.msg && <p className="error">{props.msg}</p>}

      <button className={paused ? "big-btn go" : "big-btn"} onClick={() => onCommand({ type: paused ? "resume" : "pause" })}>
        {paused ? "Resume" : "Pause"}
      </button>
      <div className="btn-row">
        <button className="mid-btn" onClick={() => onCommand({ type: "next" })}>
          Next ▶
        </button>
        <button className="mid-btn" onClick={() => onCommand({ type: "extend", sec: 30 })}>
          +30 s
        </button>
      </div>

      <button className="btn secondary wide" aria-expanded={more} onClick={() => setMore((m) => !m)}>
        {more ? "Less" : "More"}
      </button>
      {more && (
        <div className="more-grid">
          <button className="mid-btn" onClick={() => onCommand({ type: "previous" })}>
            ◀ Back
          </button>
          <button className="mid-btn" onClick={() => onCommand({ type: "restartBlock" })}>
            Restart block
          </button>
          <button className="mid-btn" onClick={() => onCommand({ type: "insertRest", sec: 30 })}>
            {seg.kind === "rest" ? "Rest +30 s" : "Add 30 s rest"}
          </button>
          <button className="mid-btn" onClick={() => onCommand({ type: "insertRest", sec: 60 })}>
            {seg.kind === "rest" ? "Rest +1 min" : "Add 1 min rest"}
          </button>
          <button className="mid-btn" onClick={() => onCommand({ type: "mute" })}>
            {state.muted ? "Unmute TV" : "Mute TV"}
          </button>
          <HoldButton label="Hold to end" onDone={() => onCommand({ type: "end" })} />
        </div>
      )}
    </main>
  );
}

/** A button that fires only after being held, so End can't be tapped by accident. */
function HoldButton(props: { label: string; onDone: () => void }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | null>(null);
  const stop = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  const begin = (e: React.PointerEvent | React.KeyboardEvent) => {
    if ("key" in e && e.key !== " " && e.key !== "Enter") return;
    if ("key" in e && e.repeat) return;
    e.preventDefault();
    setHolding(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setHolding(false);
      navigator.vibrate?.([30, 40, 30]);
      props.onDone();
    }, END_HOLD_MS);
  };
  useEffect(() => stop, []);
  return (
    <button
      className={holding ? "mid-btn hold holding" : "mid-btn hold"}
      style={{ ["--hold-ms" as string]: `${END_HOLD_MS}ms` }}
      onPointerDown={begin}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={begin}
      onKeyUp={stop}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="hold-fill" aria-hidden />
      <span className="hold-text">{holding ? "Keep holding…" : props.label}</span>
    </button>
  );
}
