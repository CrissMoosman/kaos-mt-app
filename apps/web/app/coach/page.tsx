"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { User } from "@supabase/supabase-js";
import {
  compile,
  liveTimeline,
  formatClock,
  position,
  type Command,
  type Workout,
} from "@kaos/engine";
import { hasSupabase, supabase } from "@/lib/supabase";
import { syncServerClock } from "@/lib/serverClock";
import {
  GYM_ID,
  errorText,
  sendCommand,
  type DisplayRow,
  type Role,
  type Room,
  type SessionRow,
  type VersionRow,
  type WorkoutRow,
} from "@/lib/db";
import { PREP_SEC } from "@/components/tv/TvPlayer";
import { TV_SILENT_AFTER_MS } from "@/lib/live";
import { Members } from "@/components/coach/Members";
import { ExerciseClips } from "@/components/coach/ExerciseClips";
import { LibraryPlanner } from "@/components/coach/LibraryPlanner";
import { UnpublishedPill } from "@/components/coach/UnpublishedPill";
import { AbbreviationsSection } from "@/components/coach/Abbreviations";
import { AppShell } from "@/components/nav/AppShell";

type Load = "loading" | "signed-out" | "no-access" | "ready";

export default function CoachPage() {
  const [load, setLoad] = useState<Load>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  const [canBootstrap, setCanBootstrap] = useState(false);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [displays, setDisplays] = useState<DisplayRow[]>([]);
  const [workouts, setWorkouts] = useState<WorkoutRow[]>([]);
  const [sessions, setSessions] = useState<Record<string, SessionRow>>({});
  const [versions, setVersions] = useState<Record<string, VersionRow>>({});
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const clock = useRef<() => number>(() => Date.now());

  const db = useMemo(() => (hasSupabase() ? supabase() : null), []);

  const fetchVersion = useCallback(
    async (id: string) => {
      if (!db) return;
      const { data } = await db.from("workout_versions").select("*").eq("id", id).single();
      if (data) setVersions((v) => ({ ...v, [id]: data as VersionRow }));
    },
    [db],
  );

  const refresh = useCallback(async () => {
    if (!db) return;
    const [r, d, w, s] = await Promise.all([
      db.from("rooms").select("*").eq("organization_id", GYM_ID).order("created_at"),
      db.from("displays").select("*").eq("organization_id", GYM_ID).order("paired_at"),
      db.from("workouts").select("*, unpublished_changes").eq("organization_id", GYM_ID).is("archived_at", null).order("updated_at", { ascending: false }),
      db.from("sessions").select("*").eq("organization_id", GYM_ID).neq("status", "ended"),
    ]);
    const err = r.error ?? d.error ?? w.error ?? s.error;
    if (err) setError(errorText(err));
    setRooms((r.data ?? []) as Room[]);
    setDisplays((d.data ?? []) as DisplayRow[]);
    setWorkouts((w.data ?? []) as WorkoutRow[]);
    const byRoom: Record<string, SessionRow> = {};
    for (const row of (s.data ?? []) as SessionRow[]) {
      byRoom[row.room_id] = row;
      void fetchVersion(row.workout_version_id);
    }
    setSessions(byRoom);
  }, [db, fetchVersion]);

  // Who is this, and may they coach?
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
      setUser(u);
      const m = await db.from("organization_members").select("role, status").eq("organization_id", GYM_ID).eq("user_id", u.id).maybeSingle();
      const r = m.data?.status === "active" ? (m.data.role as Role) : null;
      if (r !== "admin" && r !== "coach") {
        const b = await db.rpc("bootstrap_gyms");
        setCanBootstrap(((b.data ?? []) as { id: string }[]).some((g) => g.id === GYM_ID));
        setLoad("no-access");
        return;
      }
      setRole(r);
      clock.current = (await syncServerClock(db)).now;
      await refresh();
      setLoad("ready");
    })();
  }, [db, refresh]);

  // Arriving from the menu on another page (/coach#members): the sections
  // only exist once the data is in, so jump to it then.
  useEffect(() => {
    if (load !== "ready" || !window.location.hash) return;
    const t = window.setTimeout(() => document.getElementById(window.location.hash.slice(1))?.scrollIntoView(), 250);
    return () => window.clearTimeout(t);
  }, [load]);

  // Follow every room's session live, and tick the countdowns.
  useEffect(() => {
    if (!db || load !== "ready") return;
    const channel = db
      .channel("coach-sessions")
      .on("postgres_changes", { event: "*", schema: "public", table: "sessions", filter: `organization_id=eq.${GYM_ID}` }, (p) => {
        const row = p.new as SessionRow;
        if (!row?.room_id) return;
        setSessions((all) => {
          const current = all[row.room_id];
          if (row.status === "ended") {
            if (current?.id !== row.id) return all;
            const { [row.room_id]: _, ...rest } = all;
            return rest;
          }
          if (current && current.id === row.id && current.seq >= row.seq) return all;
          return { ...all, [row.room_id]: row };
        });
        void fetchVersion(row.workout_version_id);
      })
      .subscribe();
    const tick = window.setInterval(() => setNow(clock.current()), 250);
    // TVs report in every 15 s; keep their on/off status current.
    const tvPoll = window.setInterval(async () => {
      const { data } = await db.from("displays").select("*").eq("organization_id", GYM_ID).order("paired_at");
      if (data) setDisplays(data as DisplayRow[]);
    }, 15_000);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(tvPoll);
      void db.removeChannel(channel);
    };
  }, [db, load, fetchVersion]);

  const run = useCallback(async (f: () => Promise<unknown>) => {
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  if (load === "loading") return <main className="page" />;

  if (load === "signed-out") {
    return (
      <main className="page narrow">
        <p className="brand">KAOSMT</p>
        <h1>Coach</h1>
        <p>
          <Link className="btn" href="/login?as=coach">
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
        <h1>Almost there</h1>
        <p className="muted">Signed in as {user?.email}.</p>
        {canBootstrap ? (
          <>
            <p>You’re the first person here. Set up KAOSMT and become its admin.</p>
            <button
              className="btn"
              onClick={() =>
                run(async () => {
                  const { data, error } = await db!.rpc("claim_first_admin", { p_org: GYM_ID });
                  if (error) throw error;
                  if (!data) throw new Error("Someone else already set up this gym.");
                  window.location.reload();
                })
              }
            >
              Set up KAOSMT
            </button>
          </>
        ) : (
          <>
            <p>Your account isn’t a coach account yet. Ask a KAOS admin to add you.</p>
            <p>
              <Link className="btn secondary" href="/app">
                Go to the member app
              </Link>
            </p>
          </>
        )}
        {error && <p className="error">{error}</p>}
        <SignOut />
      </main>
    );
  }

  const latestVersionId = async (w: WorkoutRow): Promise<string> => {
    const { data, error } = await db!
      .from("workout_versions")
      .select("id")
      .eq("workout_id", w.id)
      .eq("version", w.current_version ?? 0)
      .single();
    if (error || !data) throw new Error("Publish this workout before showing it on a TV.");
    return data.id as string;
  };

  return (
    <AppShell active="/coach" className="page coach">
      <h1 className="dash-title">Dashboard</h1>

      {error && <p className="error">{error}</p>}

      <section id="rooms">
        <h2>Rooms</h2>
        {rooms.map((room) => {
          const s = sessions[room.id];
          const v = s ? versions[s.workout_version_id] : undefined;
          const tvs = displays.filter((d) => d.room_id === room.id);
          return (
            <div className="card" key={room.id}>
              <div className="card-head">
                <strong>{room.name}</strong>
                <span>
                  {role === "admin" && (
                    <button
                      className="link-btn"
                      onClick={() =>
                        run(async () => {
                          const name = window.prompt("Room name", room.name)?.trim();
                          if (!name || name === room.name) return;
                          const { error } = await db!.from("rooms").update({ name }).eq("id", room.id);
                          if (error) throw error.code === "23505" ? new Error(`There’s already a room called “${name}”.`) : error;
                          await refresh();
                        })
                      }
                    >
                      Rename
                    </button>
                  )}{" "}
                  <Link className="btn small" href={`/remote?room=${room.id}`}>
                    Phone remote
                  </Link>
                </span>
              </div>
              {s && v ? (
                <RoomSession
                  session={s}
                  workout={v.data}
                  now={now}
                  onCommand={(cmd) =>
                    run(async () => {
                      const r = await sendCommand(db!, s, v.data, cmd, clock.current());
                      if (r.session) setSessions((all) => ({ ...all, [room.id]: r.session! }));
                      if (!r.ok && r.reason === "stale") setError("Someone else changed the workout first. Showing the latest.");
                    })
                  }
                />
              ) : (
                <p className="muted">Nothing on the TV. Pick a workout below and choose “Show on {room.name}”.</p>
              )}
              {tvs.length === 0 ? (
                <p className="muted small">No TV paired to this room.</p>
              ) : (
                <ul className="tv-admin">
                  {tvs.map((d) => {
                    const on = d.last_seen_at !== null && now - new Date(d.last_seen_at).getTime() < TV_SILENT_AFTER_MS;
                    return (
                      <li key={d.id}>
                        <span className={on ? "dot on" : "dot"} aria-hidden />
                        <strong>{d.name}</strong>{" "}
                        <span className="muted small">
                          {on ? "on" : d.last_seen_at ? `off · last seen ${new Date(d.last_seen_at).toLocaleTimeString()}` : "not seen yet"}
                          {d.plays_audio && (on ? (d.audio_armed ? " · plays the sound" : " · plays the sound · press OK on its remote") : " · plays the sound")}
                        </span>{" "}
                        {!d.plays_audio && (
                          <button
                            className="link-btn"
                            onClick={() =>
                              run(async () => {
                                const { error } = await db!.rpc("set_audio_display", { p_display_id: d.id });
                                if (error) throw error;
                                await refresh();
                              })
                            }
                          >
                            Play sound here
                          </button>
                        )}{" "}
                        {role === "admin" && (
                          <button
                            className="link-btn"
                            onClick={() =>
                              run(async () => {
                                if (!window.confirm(`Remove ${d.name}? It will show a new pairing code.`)) return;
                                const { error } = await db!.rpc("revoke_display", { p_display_id: d.id });
                                if (error) throw error;
                                await refresh();
                              })
                            }
                          >
                            Remove
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
        {role === "admin" && <AddRoom onAdded={refresh} />}
      </section>

      {role === "admin" && <PairTv rooms={rooms} onPaired={refresh} />}

      <section id="workouts">
        <div className="section-head">
          <h2>Workouts</h2>
          <span>
            <Link className="btn secondary" href="/paste">
              Paste text
            </Link>
            <Link className="btn" href="/builder">
              New workout
            </Link>
          </span>
        </div>
        {workouts.length === 0 && <p className="muted">No workouts yet. Build one, or paste one you’ve already written.</p>}
        <table className="blocks">
          <tbody>
            {workouts.map((w) => (
              <tr key={w.id}>
                <td>
                  <button
                    className={w.pinned ? "pin on" : "pin"}
                    aria-pressed={w.pinned}
                    aria-label={w.pinned ? `Unpin ${w.name}` : `Pin ${w.name} to the top of the phone remote`}
                    title={w.pinned ? "Pinned to the top of the phone remote" : "Pin to the top of the phone remote"}
                    onClick={() =>
                      run(async () => {
                        const { error } = await db!.from("workouts").update({ pinned: !w.pinned }).eq("id", w.id);
                        if (error) throw error;
                        setWorkouts((all) => all.map((x) => (x.id === w.id ? { ...x, pinned: !w.pinned } : x)));
                      })
                    }
                  >
                    {w.pinned ? "★" : "☆"}
                  </button>{" "}
                  <strong>{w.name}</strong>
                  <div className="muted small">
                    {w.audience === "home" ? "Home · " : ""}
                    {w.current_version ? `Version ${w.current_version}` : "Draft"} · updated{" "}
                    {new Date(w.updated_at).toLocaleDateString()}
                    {w.unpublished_changes && (
                      <>
                        {" "}
                        <UnpublishedPill />
                      </>
                    )}
                  </div>
                </td>
                <td className="actions-cell">
                  {rooms.map((room) => (
                    <button
                      key={room.id}
                      className="btn small"
                      disabled={!w.current_version}
                      onClick={() =>
                        run(async () => {
                          const current = sessions[room.id];
                          if (current && current.status !== "lobby" && !window.confirm(`End the workout running in ${room.name}?`)) return;
                          const versionId = await latestVersionId(w);
                          const { data, error } = await db!.rpc("load_session", { p_room_id: room.id, p_version_id: versionId });
                          if (error) throw error;
                          setSessions((all) => ({ ...all, [room.id]: data as SessionRow }));
                          await fetchVersion(versionId);
                        })
                      }
                    >
                      Show on {room.name}
                    </button>
                  ))}
                  <Link className="btn small secondary" href={`/builder?workout=${w.id}`}>
                    Edit
                  </Link>
                  <Link className="btn small secondary" href={`/builder?duplicate=${w.id}`}>
                    Duplicate
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {db && <AbbreviationsSection db={db} />}
      {db && <LibraryPlanner db={db} workouts={workouts} onChanged={refresh} />}
      {db && role && <Members db={db} role={role} />}
      {db && <ExerciseClips db={db} />}
    </AppShell>
  );
}

function RoomSession(props: { session: SessionRow; workout: Workout; now: number; onCommand: (c: Command) => void }) {
  const { session, workout, now, onCommand } = props;
  const base = useMemo(() => compile(workout, { prepSec: PREP_SEC }), [workout]);
  const timeline = useMemo(() => liveTimeline(base, session.state), [base, session.state]);
  const pos = position(timeline, session.state, now || Date.now());
  const status = session.state.status;
  const done = status !== "lobby" && pos.done;

  let line: string;
  if (status === "lobby") line = "Ready in the lobby";
  else if (done) line = "Finished";
  else if (pos.segment) {
    const what = pos.segment.kind === "work" ? pos.segment.label : pos.segment.kind === "rest" ? "Rest" : "Get ready";
    line = `${what} · ${formatClock(pos.segmentRemainingMs)} · ${formatClock(pos.totalRemainingMs)} left`;
  } else line = "";

  return (
    <div className="room-session">
      <div>
        <strong>{workout.name}</strong>
        <div className={status === "paused" ? "paused-text" : "muted"}>
          {status === "paused" ? "Paused · " : ""}
          {line}
        </div>
      </div>
      <div className="controls">
        {status === "lobby" && (
          <button className="btn" onClick={() => onCommand({ type: "start" })}>
            Start
          </button>
        )}
        {(status === "running" || status === "paused") && !done && (
          <>
            <button className="btn" onClick={() => onCommand({ type: status === "paused" ? "resume" : "pause" })}>
              {status === "paused" ? "Resume" : "Pause"}
            </button>
            <button className="btn secondary" onClick={() => onCommand({ type: "previous" })}>
              ◀ Back
            </button>
            <button className="btn secondary" onClick={() => onCommand({ type: "next" })}>
              Skip ▶
            </button>
            <button className="btn secondary" onClick={() => onCommand({ type: "extend", sec: 30 })}>
              +30 s
            </button>
            <button
              className="btn secondary"
              onClick={() => window.confirm("End the workout on the TV?") && onCommand({ type: "end" })}
            >
              End
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function PairTv(props: { rooms: Room[]; onPaired: () => Promise<void> }) {
  const [code, setCode] = useState("");
  const [roomId, setRoomId] = useState("");
  const [name, setName] = useState("Gym TV");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const room = roomId || props.rooms[0]?.id || "";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    const { error } = await supabase().rpc("pair_display", { p_code: code, p_room_id: room, p_name: name });
    if (error) setMsg({ ok: false, text: errorText(error) });
    else {
      setMsg({ ok: true, text: `${name} is paired. It will show the room’s workout in a few seconds.` });
      setCode("");
      await props.onPaired();
    }
  };

  return (
    <section id="pair-tv">
      <h2>Pair a TV</h2>
      <p className="muted">
        Open <code>/tv</code> in the TV’s web browser. It shows a 6-digit code; type it here.
      </p>
      <form className="pair-form" onSubmit={submit}>
        <label className="field">
          <span>Code on the TV</span>
          <input inputMode="numeric" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} placeholder="123 456" />
        </label>
        <label className="field">
          <span>Room</span>
          <select value={room} onChange={(e) => setRoomId(e.target.value)}>
            {props.rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>TV name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <button className="btn" disabled={code.replace(/\D/g, "").length !== 6 || !room}>
          Pair TV
        </button>
      </form>
      {msg && <p className={msg.ok ? "ok" : "error"}>{msg.text}</p>}
    </section>
  );
}

function AddRoom(props: { onAdded: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    const { error } = await supabase().from("rooms").insert({ organization_id: GYM_ID, name: name.trim() });
    if (error) setMsg(error.code === "23505" ? `There’s already a room called “${name.trim()}”.` : errorText(error));
    else {
      setName("");
      await props.onAdded();
    }
  };
  return (
    <form className="pair-form" onSubmit={submit}>
      <label className="field">
        <span>New room</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Bag area" />
      </label>
      <button className="btn secondary" disabled={!name.trim()}>
        Add room
      </button>
      {msg && <p className="error">{msg}</p>}
    </form>
  );
}

function SignOut() {
  return (
    <button
      className="link-btn"
      onClick={async () => {
        await supabase().auth.signOut();
        window.location.href = "/";
      }}
    >
      Sign out
    </button>
  );
}
