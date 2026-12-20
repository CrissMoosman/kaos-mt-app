"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { User } from "@supabase/supabase-js";
import {
  blockDurationSec,
  formatClock,
  missingBodyweight,
  usesKettlebell,
  withoutKettlebell,
  workoutEquipment,
  type Workout,
} from "@kaos/engine";
import { hasSupabase, supabase } from "@/lib/supabase";
import { GYM_ID, errorText, type VersionRow } from "@/lib/db";
import { deviceLabel, homeLibrary, memberAppStatus, type MemberAppStatus, type WaiverRow } from "@/lib/members";
import { saveWorkout } from "@/lib/storage";

/**
 * The member app: phone-first home training. GymDesk decides who gets in;
 * the waiver must be accepted before any workout opens; then the home library.
 */

type Load = "loading" | "signed-out" | "error" | "ready";
type View = { kind: "library" } | { kind: "workout"; id: string } | { kind: "profile" };

const NO_KB_KEY = "kaos.member.noKettlebell";

export default function MemberApp() {
  const db = useMemo(() => (hasSupabase() ? supabase() : null), []);
  const [load, setLoad] = useState<Load>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<MemberAppStatus | null>(null);
  const [library, setLibrary] = useState<VersionRow[] | null>(null);
  const [view, setView] = useState<View>({ kind: "library" });
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    if (!db) return;
    setError(null);
    try {
      const s = await memberAppStatus(db, GYM_ID);
      setStatus(s);
      const open = s.access === "staff" || (s.access === "member" && s.waiverAccepted);
      setLibrary(open ? await homeLibrary(db, GYM_ID) : null);
      setLoad("ready");
    } catch (e) {
      setError(errorText(e));
      setLoad("error");
    }
  }, [db]);

  useEffect(() => {
    if (!db) {
      setLoad("signed-out");
      return;
    }
    void db.auth.getSession().then(async ({ data }) => {
      const u = data.session?.user;
      if (!u || u.is_anonymous) {
        setLoad("signed-out");
        return;
      }
      setUser(u);
      await check();
    });
  }, [db, check]);

  // Back button: workout → library.
  useEffect(() => {
    const onPop = () => setView({ kind: "library" });
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = (v: View) => {
    if (v.kind !== "library") window.history.pushState(null, "", window.location.pathname);
    setView(v);
    window.scrollTo(0, 0);
  };

  const signOut = async () => {
    await db?.auth.signOut();
    window.location.replace("/app");
  };

  if (load === "loading") return <main className="page member" />;

  if (load === "signed-out") {
    return (
      <Shell>
        <h1>Train at home with KAOSMT</h1>
        <p className="muted">Sign in with the same email you use for your KAOSMT membership in GymDesk.</p>
        <Link className="btn wide" href="/login?next=/app">
          Sign in
        </Link>
      </Shell>
    );
  }

  if (load === "error" || !status) {
    return (
      <Shell>
        <h1>Something went wrong</h1>
        <p className="error">{error ?? "Couldn’t reach the server."}</p>
        <button className="btn" onClick={() => void check()}>
          Try again
        </button>
      </Shell>
    );
  }

  const email = user?.email ?? "this email";
  if (status.access === "not_found" || status.access === "removed" || status.access === "paused") {
    const text = {
      not_found: (
        <>
          We couldn’t find a KAOSMT membership for <strong>{email}</strong>. Sign in with the email on your GymDesk
          account. If you only just joined, it can take a few minutes to come through.
        </>
      ),
      removed: (
        <>
          Your membership for <strong>{email}</strong> isn’t active in GymDesk right now, or your plan doesn’t include
          remote training. Once it’s sorted in GymDesk, you’ll be able to sign in again.
        </>
      ),
      paused: <>Your coach has paused your app access. Have a word with them at the gym to turn it back on.</>,
    }[status.access];
    return (
      <Shell>
        <h1>{status.access === "paused" ? "Access paused" : "No access yet"}</h1>
        <p>{text}</p>
        <div className="btn-row">
          <button className="btn" onClick={() => void check()}>
            Check again
          </button>
          <button className="btn secondary" onClick={() => void signOut()}>
            Use a different email
          </button>
        </div>
      </Shell>
    );
  }

  if (status.access === "member" && !status.waiverAccepted) {
    if (!status.waiver) {
      return (
        <Shell>
          <h1>Almost ready</h1>
          <p>The gym is finishing its waiver. You’ll be able to start training as soon as it’s published.</p>
          <button className="btn" onClick={() => void check()}>
            Check again
          </button>
        </Shell>
      );
    }
    return <WaiverScreen db={db!} waiverId={status.waiver.id} defaultName={status.name ?? ""} onAccepted={check} />;
  }

  return (
    <main className="page member">
      <header className="member-head">
        <span className="brand">KAOSMT</span>
        <button className="link-btn" onClick={() => (view.kind === "profile" ? window.history.back() : go({ kind: "profile" }))}>
          {view.kind === "profile" ? "Workouts" : "Profile"}
        </button>
      </header>
      {error && <p className="error">{error}</p>}
      {view.kind === "profile" ? (
        <Profile db={db!} email={email} staff={status.access === "staff"} onSignOut={signOut} />
      ) : view.kind === "workout" && library?.find((v) => v.id === view.id) ? (
        <WorkoutDetail version={library.find((v) => v.id === view.id)!} onBack={() => window.history.back()} />
      ) : (
        <Library library={library ?? []} staff={status.access === "staff"} onOpen={(id) => go({ kind: "workout", id })} />
      )}
    </main>
  );
}

function Shell(props: { children: React.ReactNode }) {
  return (
    <main className="page narrow member">
      <p className="brand">KAOSMT</p>
      {props.children}
    </main>
  );
}

// ---------------------------------------------------------------------------
// Waiver
// ---------------------------------------------------------------------------

function WaiverScreen(props: {
  db: ReturnType<typeof supabase>;
  waiverId: string;
  defaultName: string;
  onAccepted: () => Promise<void>;
}) {
  const { db, waiverId } = props;
  const [waiver, setWaiver] = useState<WaiverRow | null>(null);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [name, setName] = useState(props.defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void db
      .from("waivers")
      .select("*")
      .eq("id", waiverId)
      .single()
      .then(({ data, error }) => {
        if (error) setError(errorText(error));
        else setWaiver(data as WaiverRow);
      });
  }, [db, waiverId]);

  const onScroll = useCallback(() => {
    const el = box.current;
    if (el && el.scrollTop + el.clientHeight >= el.scrollHeight - 12) setReachedEnd(true);
  }, []);
  // A short waiver that fits without scrolling counts as read.
  useEffect(() => {
    if (waiver) requestAnimationFrame(onScroll);
  }, [waiver, onScroll]);

  const ready = reachedEnd && agreed && name.trim().length >= 2 && !busy;
  const accept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    const { error } = await db.rpc("accept_waiver", { p_waiver_id: waiverId, p_typed_name: name.trim(), p_device: deviceLabel() });
    if (error) {
      setError(errorText(error));
      setBusy(false);
      return;
    }
    await props.onAccepted();
  };

  return (
    <main className="page narrow member">
      <p className="brand">KAOSMT</p>
      <h1>{waiver?.title ?? "Waiver"}</h1>
      <p className="muted small">
        Please read it all before your first workout{waiver && waiver.version > 1 ? ". It has been updated since you last signed" : ""}.
      </p>
      <div className="waiver-text" ref={box} onScroll={onScroll} tabIndex={0}>
        {waiver ? waiver.body : "Loading…"}
      </div>
      {!reachedEnd && waiver && <p className="muted small">Scroll to the end to continue.</p>}
      <form onSubmit={accept}>
        <label className="check">
          <input type="checkbox" checked={agreed} disabled={!reachedEnd} onChange={(e) => setAgreed(e.target.checked)} />
          <span>I have read and agree to this waiver</span>
        </label>
        <label className="field">
          <span>Type your full name to sign</span>
          <input value={name} autoComplete="name" disabled={!reachedEnd} onChange={(e) => setName(e.target.value)} />
        </label>
        {error && <p className="error">{error}</p>}
        <button className="btn wide" disabled={!ready}>
          {busy ? "Saving…" : "Agree and continue"}
        </button>
      </form>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

type LengthFilter = "any" | "short" | "mid" | "long";
const LENGTHS: { id: LengthFilter; label: string; test: (min: number) => boolean }[] = [
  { id: "any", label: "Any length", test: () => true },
  { id: "short", label: "Under 20 min", test: (m) => m < 20 },
  { id: "mid", label: "20–30 min", test: (m) => m >= 20 && m <= 30 },
  { id: "long", label: "Over 30 min", test: (m) => m > 30 },
];

/** Equipment a workout needs once kettlebell moves are swapped out. */
function equipmentWithoutKettlebell(w: Workout): string[] {
  return workoutEquipment(missingBodyweight(w).length ? w : withoutKettlebell(w));
}

function Library(props: { library: VersionRow[]; staff: boolean; onOpen: (id: string) => void }) {
  const [length, setLength] = useState<LengthFilter>("any");
  const [noEquipment, setNoEquipment] = useState(false);
  const test = LENGTHS.find((l) => l.id === length)!.test;
  const shown = props.library.filter(
    (v) => test(v.total_ms / 60000) && (!noEquipment || equipmentWithoutKettlebell(v.data).length === 0),
  );

  return (
    <>
      <h1>Workouts</h1>
      {props.staff && <p className="muted small">You’re signed in as staff: this is what members see.</p>}
      <div className="filter-row">
        {LENGTHS.map((l) => (
          <button key={l.id} className={`chip${length === l.id ? " on" : ""}`} onClick={() => setLength(l.id)}>
            {l.label}
          </button>
        ))}
        <button className={`chip${noEquipment ? " on" : ""}`} onClick={() => setNoEquipment(!noEquipment)}>
          No equipment
        </button>
      </div>
      {props.library.length === 0 && <p className="muted">No home workouts yet. Your coaches are on it.</p>}
      {props.library.length > 0 && shown.length === 0 && <p className="muted">Nothing matches. Try another filter.</p>}
      <ul className="member-list">
        {shown.map((v) => {
          const kb = usesKettlebell(v.data);
          return (
            <li key={v.id}>
              <button className="member-card" onClick={() => props.onOpen(v.id)}>
                <span className="member-card-name">{v.data.name}</span>
                <span className="muted small">
                  {Math.round(v.total_ms / 60000)} min · {v.data.blocks.filter((b) => b.type !== "rest").length} blocks
                  {kb ? " · kettlebell or bodyweight" : v.equipment.length ? ` · ${v.equipment.join(", ")}` : " · no equipment"}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

// ---------------------------------------------------------------------------
// Before starting
// ---------------------------------------------------------------------------

function WorkoutDetail(props: { version: VersionRow; onBack: () => void }) {
  const original = props.version.data;
  const hasKb = usesKettlebell(original);
  const canSwap = hasKb && missingBodyweight(original).length === 0;
  const [noKb, setNoKb] = useState(false);
  useEffect(() => {
    setNoKb(window.localStorage.getItem(NO_KB_KEY) === "1");
  }, []);
  const toggle = (on: boolean) => {
    setNoKb(on);
    window.localStorage.setItem(NO_KB_KEY, on ? "1" : "0");
  };

  const workout = noKb && canSwap ? withoutKettlebell(original) : original;
  const equipment = workoutEquipment(workout);

  const start = () => {
    // The phone player arrives in week 8; until then, the offline TV player runs it.
    saveWorkout({ ...workout, id: `${props.version.id}${noKb && canSwap ? "-bw" : ""}` });
    window.location.href = "/tv/local";
  };

  return (
    <>
      <button className="link-btn" onClick={props.onBack}>
        ← Workouts
      </button>
      <h1>{original.name}</h1>
      <p className="member-total">{formatClock(props.version.total_ms)}</p>
      <p className="muted">{equipment.length ? `You’ll need: ${equipment.join(", ")}` : "No equipment needed"}</p>

      {canSwap && (
        <label className="switch-row">
          <span>
            <strong>No kettlebell</strong>
            <span className="muted small">Swap every kettlebell move for a bodyweight one. Timing stays the same.</span>
          </span>
          <input type="checkbox" role="switch" checked={noKb} onChange={(e) => toggle(e.target.checked)} />
        </label>
      )}

      <ol className="member-blocks">
        {workout.blocks.map((b) => (
          <li key={b.id} className={b.type === "rest" ? "rest" : ""}>
            <div className="member-block-head">
              <span>{b.name}</span>
              <span className="muted">{formatClock(blockDurationSec(b) * 1000)}</span>
            </div>
            {b.type !== "rest" && (
              <ul>
                {b.exercises.map((e, i) => (
                  <li key={i}>
                    {e.name}
                    {e.swappedFrom && <span className="muted small"> · instead of {e.swappedFrom}</span>}
                  </li>
                ))}
                {b.rounds > 1 && <li className="muted small">× {b.rounds} rounds</li>}
              </ul>
            )}
          </li>
        ))}
      </ol>

      <button className="btn wide member-start" onClick={start}>
        Start workout
      </button>
    </>
  );
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

type Signed = { waiver_version: number; typed_name: string; accepted_at: string; waiver_id: string };

function Profile(props: { db: ReturnType<typeof supabase>; email: string; staff: boolean; onSignOut: () => Promise<void> }) {
  const { db } = props;
  const [signed, setSigned] = useState<Signed | null>(null);
  const [text, setText] = useState<WaiverRow | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    void db
      .from("waiver_acceptances")
      .select("waiver_id, waiver_version, typed_name, accepted_at")
      .eq("organization_id", GYM_ID)
      .order("waiver_version", { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => setSigned((data as Signed | null) ?? null));
  }, [db]);

  const read = async () => {
    if (!signed) return;
    if (!text) {
      const { data } = await db.from("waivers").select("*").eq("id", signed.waiver_id).single();
      setText(data as WaiverRow);
    }
    setOpen(!open);
  };

  return (
    <>
      <h1>Profile</h1>
      <p>
        Signed in as <strong>{props.email}</strong>
      </p>
      {signed ? (
        <>
          <p className="muted">
            You signed waiver version {signed.waiver_version} as “{signed.typed_name}” on{" "}
            {new Date(signed.accepted_at).toLocaleDateString(undefined, { dateStyle: "medium" })}.
          </p>
          <button className="btn secondary" onClick={() => void read()}>
            {open ? "Hide the waiver" : "Read the waiver you signed"}
          </button>
          {open && text && <div className="waiver-text open">{text.body}</div>}
        </>
      ) : (
        !props.staff && <p className="muted">No signed waiver found.</p>
      )}
      <p className="muted small">Your membership and billing are managed in GymDesk.</p>
      <button className="btn secondary" onClick={() => void props.onSignOut()}>
        Sign out
      </button>
    </>
  );
}
