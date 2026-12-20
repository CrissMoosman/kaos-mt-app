"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  compile,
  formatClock,
  liveTimeline,
  missingBodyweight,
  newSession,
  position,
  usesKettlebell,
  withoutKettlebell,
  workoutFocus,
  type SessionState,
  type Workout,
} from "@kaos/engine";
import { PREP_SEC, TvPlayer } from "@/components/tv/TvPlayer";
import { TopBar } from "@/components/tv/views";
import { GYM_ID, type VersionRow } from "@/lib/db";
import { flushOutbox, queueCompletion } from "@/lib/history";
import { homeLibrary, memberAppStatus } from "@/lib/members";
import { MIN_RECORD_MS, activeMs } from "@/lib/solo";
import { hasSupabase, supabase } from "@/lib/supabase";

/**
 * A member's own smart TV. It shows a code; the member approves it on their
 * phone (Profile → Show on a TV) and the TV signs in as them. Then their home
 * workouts, picked with the remote, play full screen with bells and beeps.
 */

type Phase =
  | { kind: "loading" }
  | { kind: "gym-tv" }
  | { kind: "code"; code: string; expiresAt: number }
  | { kind: "no-access"; text: string }
  | { kind: "library"; email: string; library: VersionRow[] }
  | { kind: "error"; text: string };

type Play = {
  clientId: string;
  versionId: string;
  workout: Workout;
  noKettlebell: boolean;
  state: SessionState;
  startedWall: string | null;
  recorded: boolean;
};

const POLL_MS = 3000;
const NO_KB_KEY = "kaos.member.noKettlebell";
const K = { ok: 13, up: 38, down: 40, back: 461, backspace: 8, escape: 27 };

export default function HomeTvPage() {
  const db = useMemo(() => (hasSupabase() ? supabase() : null), []);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [play, setPlay] = useState<Play | null>(null);
  const [saveText, setSaveText] = useState<string | null>(null);
  const pollToken = useRef<string | null>(null);

  const startCode = useCallback(async () => {
    const res = await fetch("/api/tv-login", { method: "POST", body: JSON.stringify({ action: "start" }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Couldn’t get a code");
    pollToken.current = data.pollToken;
    setPhase({ kind: "code", code: data.code, expiresAt: Date.parse(data.expiresAt) });
  }, []);

  const openLibrary = useCallback(async () => {
    if (!db) return;
    const { data } = await db.auth.getUser();
    const user = data.user;
    if (!user) return startCode();
    if (user.is_anonymous) return setPhase({ kind: "gym-tv" });
    const s = await memberAppStatus(db, GYM_ID);
    if (s.access !== "staff" && !(s.access === "member" && s.waiverAccepted)) {
      setPhase({
        kind: "no-access",
        text:
          s.access === "member"
            ? "Sign the waiver in the KAOSMT app on your phone first."
            : "This account can’t open home workouts. Check your membership in GymDesk.",
      });
      return;
    }
    setPhase({ kind: "library", email: user.email ?? "", library: await homeLibrary(db, GYM_ID) });
  }, [db, startCode]);

  useEffect(() => {
    if (!db) return setPhase({ kind: "error", text: "This app isn’t connected to its database." });
    openLibrary().catch((e) => setPhase({ kind: "error", text: e instanceof Error ? e.message : String(e) }));
  }, [db, openLibrary]);

  // Waiting for the phone: poll; a new code when this one runs out.
  useEffect(() => {
    if (phase.kind !== "code" || !db) return;
    let busy = false;
    const timer = window.setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        if (Date.now() > phase.expiresAt) return void (await startCode());
        const res = await fetch("/api/tv-login", {
          method: "POST",
          body: JSON.stringify({ action: "poll", pollToken: pollToken.current }),
        });
        const data = await res.json();
        if (data.status === "expired") await startCode();
        if (data.status === "approved") {
          const { error } = await db.auth.verifyOtp({ token_hash: data.tokenHash, type: "magiclink" });
          if (error) throw error;
          pollToken.current = null;
          await openLibrary();
        }
      } catch {
        // No signal for a moment: try again on the next tick.
      } finally {
        busy = false;
      }
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [phase, db, startCode, openLibrary]);

  // History: same outbox as the phone, sent as soon as it can be.
  const send = useCallback(async () => {
    if (!db) return;
    const r = await flushOutbox(db).catch(() => ({ left: 1, dropped: 0 }));
    setSaveText(r.left > 0 ? "Saved on this TV. It’ll go into your history when it’s back online." : r.dropped > 0 ? "This workout couldn’t be saved to your history." : "Saved to your history.");
  }, [db]);

  const finish = useCallback(
    (p: Play, state: SessionState, completed: boolean): Play => {
      if (p.recorded) return p;
      const active = activeMs(state, Date.now());
      if (active >= MIN_RECORD_MS && p.startedWall) {
        queueCompletion({
          clientId: p.clientId,
          versionId: p.versionId,
          workoutName: p.workout.name,
          startedAt: p.startedWall,
          finishedAt: new Date().toISOString(),
          activeMs: Math.min(active, Date.now() - Date.parse(p.startedWall)),
          completed,
          noKettlebell: p.noKettlebell,
        });
        void send();
      } else {
        setSaveText(null);
      }
      return { ...p, state, recorded: true };
    },
    [send],
  );

  const playRef = useRef<Play | null>(null);
  const commit = useCallback(
    (command: { type: string }, state: SessionState) => {
      const p = playRef.current;
      if (!p) return;
      let next: Play = { ...p, state };
      if (command.type === "start") next.startedWall = new Date().toISOString();
      if (state.status === "ended") next = finish(next, state, false);
      playRef.current = next;
      setPlay(next);
    },
    [finish],
  );

  const base = useMemo(() => (play ? compile(play.workout, { prepSec: PREP_SEC }) : null), [play?.workout]);
  useEffect(() => {
    if (!play || !base || play.recorded || play.state.status !== "running") return;
    const timer = window.setInterval(() => {
      const p = playRef.current;
      if (!p || p.recorded || p.state.status !== "running") return;
      if (position(liveTimeline(base, p.state), p.state, Date.now()).done) {
        const next = finish(p, p.state, true);
        playRef.current = next;
        setPlay(next);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [play, base, finish]);

  const choose = (v: VersionRow, noKb: boolean) => {
    const canSwap = usesKettlebell(v.data) && missingBodyweight(v.data).length === 0;
    const p: Play = {
      clientId: crypto.randomUUID(),
      versionId: v.id,
      workout: noKb && canSwap ? withoutKettlebell(v.data) : v.data,
      noKettlebell: noKb && canSwap,
      state: newSession(),
      startedWall: null,
      recorded: false,
    };
    playRef.current = p;
    setSaveText(null);
    setPlay(p);
  };

  const leave = useCallback(() => {
    playRef.current = null;
    setPlay(null);
  }, []);

  const signOut = async () => {
    if (!db) return;
    await db.auth.signOut({ scope: "local" });
    setPhase({ kind: "loading" });
    await startCode();
  };

  if (play) {
    const done = play.recorded;
    return (
      <TvPlayer
        workout={play.workout}
        session={play.state}
        clock={Date.now}
        commit={commit}
        onReset={leave}
        onLobbyBack={leave}
        banner={done ? saveText : null}
      />
    );
  }

  return (
    <div className="tv tv-lobby home-tv">
      <TopBar
        left={<span className="brand">KAOSMT</span>}
        right={phase.kind === "library" ? phase.email : "Train at home"}
      />
      <div className="done-body">
        {phase.kind === "loading" && <div className="done-meta">Connecting…</div>}
        {phase.kind === "error" && <div className="done-meta">{phase.text}</div>}
        {phase.kind === "gym-tv" && (
          <>
            <div className="wait-title">This is a gym TV</div>
            <div className="done-meta">It’s paired to a room at KAOSMT. Members’ own TVs open this page fresh.</div>
            <a className="start-btn" href="/tv">
              Back to the gym screen
            </a>
          </>
        )}
        {phase.kind === "code" && (
          <>
            <div className="done-meta">On your phone: KAOSMT app → Profile → Show on a TV, then enter</div>
            <div className="pair-code long">
              {phase.code.slice(0, 4)}-{phase.code.slice(4)}
            </div>
            <div className="done-meta">The code changes every 10 minutes.</div>
          </>
        )}
        {phase.kind === "no-access" && (
          <>
            <div className="wait-title">Not yet</div>
            <div className="done-meta">{phase.text}</div>
            <button className="start-btn" onClick={() => void signOut()}>
              Sign out
            </button>
          </>
        )}
        {phase.kind === "library" && <TvLibrary library={phase.library} onChoose={choose} onSignOut={() => void signOut()} />}
      </div>
    </div>
  );
}

/** The library, driven by ▲ ▼ and OK on the remote (or the pointer). */
function TvLibrary(props: { library: VersionRow[]; onChoose: (v: VersionRow, noKb: boolean) => void; onSignOut: () => void }) {
  const [noKb, setNoKb] = useState(false);
  const [focus, setFocus] = useState<string>("all");
  const [at, setAt] = useState(0);
  useEffect(() => setNoKb(window.localStorage.getItem(NO_KB_KEY) === "1"), []);

  const tags = useMemo(() => {
    const all = new Set<string>();
    for (const v of props.library) for (const f of workoutFocus(v.data)) all.add(f);
    return ["all", ...all];
  }, [props.library]);
  const shown = props.library.filter((v) => focus === "all" || workoutFocus(v.data).includes(focus));

  // Rows: the kettlebell switch, the focus picker (if any workout has tags), each workout, sign out.
  const hasFocus = tags.length > 1;
  const first = hasFocus ? 2 : 1;
  const rows = first + shown.length + 1;
  const act = useCallback(
    (i: number) => {
      if (i === 0) {
        const next = !noKb;
        setNoKb(next);
        window.localStorage.setItem(NO_KB_KEY, next ? "1" : "0");
      } else if (hasFocus && i === 1) {
        setFocus(tags[(tags.indexOf(focus) + 1) % tags.length]!);
      } else if (i < rows - 1) {
        props.onChoose(shown[i - first]!, noKb);
      } else {
        props.onSignOut();
      }
    },
    [noKb, focus, tags, hasFocus, first, rows, shown, props],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.keyCode === K.down) setAt((a) => Math.min(rows - 1, a + 1));
      else if (e.keyCode === K.up) setAt((a) => Math.max(0, a - 1));
      else if (e.keyCode === K.ok) act(at);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rows, act, at]);

  useEffect(() => {
    document.querySelector(`[data-row="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const row = (i: number) => ({
    "data-row": i,
    className: `home-tv-row${i === at ? " on" : ""}`,
    onMouseEnter: () => setAt(i),
    onClick: () => act(i),
  });

  return (
    <div className="home-tv-list">
      <button {...row(0)}>
        <span>No kettlebell</span>
        <span className="home-tv-meta">{noKb ? "On: bodyweight moves" : "Off"}</span>
      </button>
      {hasFocus && (
        <button {...row(1)}>
          <span>Focus</span>
          <span className="home-tv-meta">{focus === "all" ? "Everything" : focus} ▸</span>
        </button>
      )}
      {shown.length === 0 && <div className="done-meta">No home workouts here yet.</div>}
      {shown.map((v, i) => (
        <button key={v.id} {...row(i + first)}>
          <span>{v.data.name}</span>
          <span className="home-tv-meta">
            {formatClock(v.total_ms)}
            {workoutFocus(v.data).length ? ` · ${workoutFocus(v.data).join(", ")}` : ""}
          </span>
        </button>
      ))}
      <button {...row(rows - 1)}>
        <span>Sign out of this TV</span>
        <span className="home-tv-meta" />
      </button>
      <div className="home-tv-hint">▲ ▼ to move · OK to pick · Back from a workout returns here</div>
    </div>
  );
}
