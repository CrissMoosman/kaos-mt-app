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
  workoutFocus,
  type Workout,
} from "@kaos/engine";
import { hasSupabase, supabase } from "@/lib/supabase";
import { GYM_ID, errorText, type VersionRow } from "@/lib/db";
import { deviceLabel, homeLibrary, memberAppStatus, type MemberAppStatus, type WaiverRow } from "@/lib/members";
import { prepareClips } from "@/lib/clips";
import { groupByCategory, libraryExtras, type LibraryExtras } from "@/lib/library";
import { flushOutbox, readOutbox, summarizeHistory, type CompletionRow } from "@/lib/history";
import { clearPlay, readPlay, savePlay, type SoloPlay } from "@/lib/solo";
import { newSession } from "@kaos/engine";
import { AppShell } from "@/components/nav/AppShell";
import { MyProgramView, todaysProgramWorkouts, type MarkDay } from "@/components/member/MyProgram";
import { markDayDone, myPrograms, unmarkDayDone, type MyPrograms } from "@/lib/programs";
import { Logo } from "@/components/brand/Logo";
import { currentLayout } from "@/lib/layout";
import { RoundCarousel } from "@/components/member/RoundCarousel";

/**
 * The member app: phone-first home training. GymDesk decides who gets in;
 * the waiver must be accepted before any workout opens; then the home library.
 */

type Load = "loading" | "signed-out" | "error" | "ready";
type View = { kind: "library" } | { kind: "workout"; id: string } | { kind: "history" } | { kind: "profile" } | { kind: "program" };
type PageView = "history" | "profile" | "program";
const PAGE_VIEWS: PageView[] = ["history", "profile", "program"];

const NO_KB_KEY = "kaos.member.noKettlebell";

export default function MemberApp() {
  const db = useMemo(() => (hasSupabase() ? supabase() : null), []);
  const [load, setLoad] = useState<Load>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<MemberAppStatus | null>(null);
  const [library, setLibrary] = useState<VersionRow[] | null>(null);
  const [extras, setExtras] = useState<LibraryExtras | null>(null);
  const [programs, setPrograms] = useState<MyPrograms | null>(null);
  const [programsFailed, setProgramsFailed] = useState(false);
  const [view, setView] = useState<View>({ kind: "library" });
  const [error, setError] = useState<string | null>(null);
  const [tv, setTv] = useState(false);

  // On a TV (the remote itself is wired up for every page in TvRemote).
  useEffect(() => setTv(currentLayout() === "tv"), []);

  const check = useCallback(async () => {
    if (!db) return;
    setError(null);
    try {
      const s = await memberAppStatus(db, GYM_ID);
      setStatus(s);
      const open = s.access === "staff" || (s.access === "member" && s.waiverAccepted);
      if (open) {
        const [lib, ex, prog] = await Promise.all([
          homeLibrary(db, GYM_ID),
          // Categories, picks and programs are extras: the library still opens without them.
          libraryExtras(db, GYM_ID).catch(() => null),
          myPrograms(db, GYM_ID).catch(() => null),
        ]);
        setLibrary(lib);
        setExtras(ex);
        setPrograms(prog);
        setProgramsFailed(prog === null);
      } else setLibrary(null);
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

  // Cache this app for offline use (production only; see public/sw.js).
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js", { scope: "/app" }).catch(() => undefined);
    }
  }, []);

  // Send any workouts finished offline.
  useEffect(() => {
    if (!db || load !== "ready") return;
    const send = () => void flushOutbox(db).catch(() => undefined);
    send();
    window.addEventListener("online", send);
    return () => window.removeEventListener("online", send);
  }, [db, load]);

  // The view is in the address (/app?view=history), so the menu, reloads and
  // the back button all agree. Back from a workout returns to the library.
  useEffect(() => {
    setView(viewFromUrl());
    const onPop = () => setView(viewFromUrl());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  // Each screen starts with its main choice selected, ready for OK.
  useEffect(() => {
    if (!tv || load !== "ready") return;
    const frame = requestAnimationFrame(() => firstTarget()?.focus());
    return () => cancelAnimationFrame(frame);
  }, [tv, load, view, library === null]);
  const go = (v: View) => {
    if (v.kind === "workout") window.history.pushState(null, "", window.location.pathname);
    else window.history.replaceState(null, "", navHref(v));
    setView(v);
    window.scrollTo(0, 0);
  };
  const onNavigate = (href: string) => {
    const m = /^\/app(?:\?view=(history|profile|program))?$/.exec(href);
    if (!m) return false;
    go({ kind: (m[1] as PageView | undefined) ?? "library" });
    return true;
  };

  const signOut = async () => {
    await db?.auth.signOut();
    window.location.replace("/");
  };

  if (load === "loading") return <main className="page member" />;

  if (load === "signed-out") {
    return (
      <Shell>
        {typeof window !== "undefined" && new URLSearchParams(window.location.search).has("deleted") && (
          <p className="pill ok">Your account and history were deleted.</p>
        )}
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

  // Workouts a member can open: the home library plus anything in their programs.
  const versions = new Map<string, VersionRow>();
  for (const v of programs?.versions ?? []) versions.set(v.id, v);
  for (const v of library ?? []) versions.set(v.id, v);
  const opened = view.kind === "workout" ? versions.get(view.id) : undefined;

  // Staff can tick program days off by hand (or take a tick back).
  const markDay: MarkDay = async (v, date, done) => {
    if (done) await markDayDone(db!, v, date);
    else await unmarkDayDone(db!, v.workout_id, date);
    setPrograms((p) =>
      p && {
        ...p,
        completions: done
          ? [...p.completions, { workout_id: v.workout_id, on: date }]
          : p.completions.filter((c) => !(c.workout_id === v.workout_id && c.on === date)),
      },
    );
  };

  return (
    <AppShell active={navHref(view)} onNavigate={onNavigate} className="page member">
      {error && <p className="error">{error}</p>}
      {view.kind === "profile" ? (
        <Profile db={db!} email={email} staff={status.access === "staff"} onSignOut={signOut} />
      ) : view.kind === "history" ? (
        <HistoryView db={db!} />
      ) : view.kind === "program" ? (
        <MyProgramView
          data={programs}
          failed={programsFailed}
          versions={versions}
          onOpen={(id) => go({ kind: "workout", id })}
          onMark={status.access === "staff" ? markDay : undefined}
        />
      ) : opened ? (
        <WorkoutDetail db={db!} version={opened} onBack={() => window.history.back()} />
      ) : (
        <Library
          library={library ?? []}
          extras={extras}
          programs={programs}
          staff={status.access === "staff"}
          onOpen={(id) => go({ kind: "workout", id })}
        />
      )}
    </AppShell>
  );
}

function viewFromUrl(): View {
  const v = new URLSearchParams(window.location.search).get("view") as PageView | null;
  return v && PAGE_VIEWS.includes(v) ? { kind: v } : { kind: "library" };
}

function navHref(v: View): string {
  return (PAGE_VIEWS as string[]).includes(v.kind) ? `/app?view=${v.kind}` : "/app";
}

/** What the remote selects first on a screen: Start, a workout, or the first button. */
function firstTarget(): HTMLElement | null {
  const order = [".member-start:not([disabled])", ".resume-card .btn", ".member-card", ".shell-main main button:not([disabled])", ".shell-main main a[href]"];
  for (const selector of order) {
    const el = document.querySelector<HTMLElement>(selector);
    if (el) return el;
  }
  return null;
}

function Shell(props: { children: React.ReactNode }) {
  return (
    <main className="page narrow member">
      <Logo size={64} />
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
  const [adult, setAdult] = useState(false);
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

  const ready = reachedEnd && adult && agreed && name.trim().length >= 2 && !busy;
  const accept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    const { error } = await db.rpc("accept_waiver", {
      p_waiver_id: waiverId,
      p_typed_name: name.trim(),
      p_device: deviceLabel(),
      p_age_confirmed: adult,
    });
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
          <input type="checkbox" checked={adult} disabled={!reachedEnd} onChange={(e) => setAdult(e.target.checked)} />
          <span>I confirm that I am at least 18 years of age</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={agreed} disabled={!reachedEnd} onChange={(e) => setAgreed(e.target.checked)} />
          <span>
            I have read, understand, and voluntarily agree to this waiver. I understand that physical training involves
            inherent risks and accept responsibility for my participation.
          </span>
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

function WorkoutCard(props: { version: VersionRow; label?: string; onOpen: (id: string) => void }) {
  const v = props.version;
  const kb = usesKettlebell(v.data);
  return (
    <button className={`member-card${props.label ? " featured" : ""}`} onClick={() => props.onOpen(v.id)}>
      {props.label && <span className="featured-label">{props.label}</span>}
      <span className="member-card-name">{v.data.name}</span>
      <span className="muted small">
        {Math.round(v.total_ms / 60000)} min · {v.data.blocks.filter((b) => b.type !== "rest").length} blocks
        {kb ? " · kettlebell or bodyweight" : v.equipment.length ? ` · ${v.equipment.join(", ")}` : " · no equipment"}
        {workoutFocus(v.data).length > 0 && ` · ${workoutFocus(v.data).join(", ")}`}
      </span>
    </button>
  );
}

function Library(props: {
  library: VersionRow[];
  extras: LibraryExtras | null;
  programs: MyPrograms | null;
  staff: boolean;
  onOpen: (id: string) => void;
}) {
  const [length, setLength] = useState<LengthFilter>("any");
  const [noEquipment, setNoEquipment] = useState(false);
  const test = LENGTHS.find((l) => l.id === length)!.test;
  const [unfinished, setUnfinished] = useState<SoloPlay | null>(null);
  useEffect(() => {
    const p = readPlay();
    setUnfinished(p && !p.recorded && p.state.status !== "lobby" ? p : null);
  }, []);
  const [focus, setFocus] = useState<string | null>(null);
  const focusTags = useMemo(() => {
    const all = new Set<string>();
    for (const v of props.library) for (const f of workoutFocus(v.data)) all.add(f);
    return [...all];
  }, [props.library]);
  const ex = props.extras;
  const [category, setCategory] = useState<string | null>(null);
  const sections = useMemo(
    () => groupByCategory(props.library, ex?.categories ?? [], ex?.workoutCategory ?? {}),
    [props.library, ex],
  );
  const shown = props.library.filter(
    (v) =>
      test(v.total_ms / 60000) &&
      (!noEquipment || equipmentWithoutKettlebell(v.data).length === 0) &&
      (!focus || workoutFocus(v.data).includes(focus)),
  );
  const shownIds = new Set(shown.map((v) => v.id));
  const shownSections = sections
    .filter((s) => category === null || s.id === category)
    .map((s) => ({ ...s, items: s.items.filter((v) => shownIds.has(v.id)) }))
    .filter((s) => s.items.length > 0);
  const named = sections.filter((s) => s.id !== null);
  const pick = (workoutId: string | null | undefined) => (workoutId ? props.library.find((v) => v.workout_id === workoutId) : undefined);
  const day = pick(ex?.day);
  const week = pick(ex?.week);
  const programToday = todaysProgramWorkouts(props.programs)
    .map(({ program, day: d }) => ({ program, version: props.programs!.versions.find((v) => v.id === d.version_id) }))
    .filter((x): x is { program: (typeof x)["program"]; version: VersionRow } => !!x.version);

  return (
    <>
      {unfinished && (
        <div className="card resume-card">
          <strong>{unfinished.workout.name}</strong>
          <span className="muted small"> isn’t finished.</span>
          <div className="btn-row">
            <button className="btn" onClick={() => (window.location.href = "/app/play")}>
              Resume
            </button>
            <button
              className="btn secondary"
              onClick={() => {
                clearPlay();
                setUnfinished(null);
              }}
            >
              Discard
            </button>
          </div>
        </div>
      )}
      <h1>Workouts</h1>
      {props.staff && <p className="muted small">You’re signed in as staff: this is what members see.</p>}
      {programToday.length > 0 && (
        <div className="featured-row">
          {programToday.map(({ program, version }) => (
            <WorkoutCard key={`${program.id}-${version.id}`} version={version} label={`Today · ${program.name}`} onOpen={props.onOpen} />
          ))}
        </div>
      )}
      {(day || week) && (
        <div className="featured-row">
          {day && <WorkoutCard version={day} label="Workout of the day" onOpen={props.onOpen} />}
          {week && <WorkoutCard version={week} label="Workout of the week" onOpen={props.onOpen} />}
        </div>
      )}
      {named.length > 0 && (
        <div className="filter-row" aria-label="Category">
          <button className={`chip${category === null ? " on" : ""}`} onClick={() => setCategory(null)}>
            All
          </button>
          {named.map((s) => (
            <button key={s.id} className={`chip${category === s.id ? " on" : ""}`} onClick={() => setCategory(category === s.id ? null : s.id)}>
              {s.name}
            </button>
          ))}
        </div>
      )}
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
      {focusTags.length > 0 && (
        <div className="filter-row" aria-label="Focus">
          <button className={`chip${focus === null ? " on" : ""}`} onClick={() => setFocus(null)}>
            Any focus
          </button>
          {focusTags.map((f) => (
            <button key={f} className={`chip${focus === f ? " on" : ""}`} onClick={() => setFocus(focus === f ? null : f)}>
              {f}
            </button>
          ))}
        </div>
      )}
      {props.library.length === 0 && <p className="muted">No home workouts yet. Your coaches are on it.</p>}
      {props.library.length > 0 && shownSections.length === 0 && <p className="muted">Nothing matches. Try another filter.</p>}
      {shownSections.map((s) => (
        <section key={s.id ?? "other"} className="library-section">
          {(named.length > 0 || shownSections.length > 1) && <h2>{s.name}</h2>}
          <ul className="member-list">
            {s.items.map((v) => (
              <li key={v.id}>
                <WorkoutCard version={v} onOpen={props.onOpen} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------
// Before starting
// ---------------------------------------------------------------------------

function WorkoutDetail(props: { db: ReturnType<typeof supabase>; version: VersionRow; onBack: () => void }) {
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
  // On a TV the rounds show one at a time beside the details.
  const [tv, setTv] = useState(false);
  useEffect(() => setTv(currentLayout() === "tv"), []);

  const [preparing, setPreparing] = useState<string | null>(null);
  const start = async () => {
    // Download every clip first, so the workout keeps them with no signal.
    setPreparing("Getting the demo clips ready…");
    let clipPaths = {};
    try {
      const r = await prepareClips(props.db, props.version.id, (done, total) =>
        setPreparing(total ? `Getting the demo clips ready… ${done} of ${total}` : "Getting ready…"),
      );
      clipPaths = r.paths;
    } catch {
      // Offline or no clips: the workout runs without them.
    }
    savePlay({
      clientId: crypto.randomUUID(),
      versionId: props.version.id,
      workout,
      noKettlebell: noKb && canSwap,
      clipPaths,
      state: newSession(),
      startedWall: null,
      recorded: false,
    });
    window.location.href = "/app/play";
  };

  return (
    <div className="member-detail">
      <button className="link-btn member-detail-back" onClick={props.onBack}>
        ← Back
      </button>
      <h1>{original.name}</h1>
      <p className="member-total">{formatClock(props.version.total_ms)}</p>
      <p className="muted member-equip">{equipment.length ? `You’ll need: ${equipment.join(", ")}` : "No equipment needed"}</p>

      {canSwap && (
        <label className="switch-row">
          <span>
            <strong>No kettlebell</strong>
            <span className="muted small">Swap every kettlebell move for a bodyweight one. Timing stays the same.</span>
          </span>
          <input type="checkbox" role="switch" checked={noKb} onChange={(e) => toggle(e.target.checked)} />
        </label>
      )}

      {tv ? (
        <RoundCarousel workout={workout} />
      ) : (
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
      )}

      <button className="btn wide member-start" disabled={!!preparing} onClick={() => void start()}>
        {preparing ?? "Start workout"}
      </button>
    </div>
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
    void (async () => {
      // Staff can read every member's acceptance: ask for this user's own.
      const { data: auth } = await db.auth.getUser();
      if (!auth.user) return;
      const { data } = await db
        .from("waiver_acceptances")
        .select("waiver_id, waiver_version, typed_name, accepted_at")
        .eq("organization_id", GYM_ID)
        .eq("user_id", auth.user.id)
        .order("waiver_version", { ascending: false })
        .limit(1)
        .maybeSingle();
      setSigned((data as Signed | null) ?? null);
    })();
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
      <ShowOnTv db={db} />
      <p className="muted small">Your membership and billing are managed in GymDesk.</p>
      <button className="btn secondary" onClick={() => void props.onSignOut()}>
        Sign out
      </button>
      {!props.staff && <DeleteAccount db={db} />}
    </>
  );
}

/** Signs the member's own smart TV in: the TV at /tv/home shows the code. */
function ShowOnTv(props: { db: ReturnType<typeof supabase> }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const approve = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    const { data, error } = await props.db.rpc("approve_tv_login", { p_code: code });
    setBusy(false);
    if (error) return setResult({ ok: false, text: errorText(error) });
    const r = data as { ok: boolean; reason?: string };
    setResult(r.ok ? { ok: true, text: "Done. Your TV is signing in." } : { ok: false, text: r.reason ?? "That didn’t work." });
    if (r.ok) setCode("");
  };
  const origin = typeof window === "undefined" ? "" : window.location.host;
  return (
    <div className="card tv-code-card">
      <h2>Show on a TV</h2>
      <p className="muted small">
        On your smart TV’s web browser, open <strong>{origin}/tv/home</strong>. Type the code it shows here.
      </p>
      <form className="pair-form" onSubmit={(e) => void approve(e)}>
        <input
          aria-label="Code on the TV"
          placeholder="ABCD-EFGH"
          autoCapitalize="characters"
          autoComplete="off"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
        />
        <button className="btn" disabled={busy || code.replace(/[^A-Za-z0-9]/g, "").length < 8}>
          {busy ? "Checking…" : "Sign the TV in"}
        </button>
      </form>
      {result && <p className={result.ok ? "ok-text" : "error"}>{result.text}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

function HistoryView(props: { db: ReturnType<typeof supabase> }) {
  const { db } = props;
  const [rows, setRows] = useState<CompletionRow[] | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    await flushOutbox(db).catch(() => undefined);
    setWaiting(readOutbox().length);
    const { data, error } = await db
      .from("workout_completions")
      .select("id, workout_name, started_at, finished_at, active_ms, total_ms, completed, no_kettlebell")
      .order("finished_at", { ascending: false })
      .limit(200);
    if (error) setError(errorText(error));
    else setRows((data ?? []) as CompletionRow[]);
  }, [db]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (id: string) => {
    if (!window.confirm("Remove this workout from your history?")) return;
    const { error } = await db.from("workout_completions").delete().eq("id", id);
    if (error) setError(errorText(error));
    await load();
  };

  const summary = summarizeHistory(rows ?? []);
  return (
    <>
      <h1>History</h1>
      {error && <p className="error">{error}</p>}
      <div className="stat-row">
        <div className="stat">
          <span className="stat-value">{summary.minutesThisWeek}</span>
          <span className="muted small">minutes this week</span>
        </div>
        <div className="stat">
          <span className="stat-value">{summary.workoutsThisWeek}</span>
          <span className="muted small">workouts this week</span>
        </div>
        <div className="stat">
          <span className="stat-value">{summary.streakDays}</span>
          <span className="muted small">day streak{summary.streakDays > 0 && !summary.trainedToday ? " · train today to keep it" : ""}</span>
        </div>
      </div>
      {waiting > 0 && <p className="pill warn">{waiting} finished offline, waiting to be sent</p>}
      {rows && rows.length === 0 && <p className="muted">No workouts yet. Your first one will show up here.</p>}
      <ul className="history-list">
        {(rows ?? []).map((r) => (
          <li key={r.id}>
            <div>
              <strong>{r.workout_name}</strong>
              <div className="muted small">
                {new Date(r.finished_at).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} ·{" "}
                {Math.max(1, Math.round(r.active_ms / 60000))} min
                {r.completed ? "" : " · stopped early"}
                {r.no_kettlebell ? " · no kettlebell" : ""}
              </div>
            </div>
            <button className="link-btn" aria-label={`Remove ${r.workout_name}`} onClick={() => void remove(r.id)}>
              Remove
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function DeleteAccount(props: { db: ReturnType<typeof supabase> }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    setError(null);
    const { error } = await props.db.rpc("delete_my_account");
    if (error) {
      setError(errorText(error));
      setBusy(false);
      return;
    }
    clearPlay();
    try {
      window.localStorage.removeItem("kaos.member.outbox");
    } catch {
      // ignore
    }
    await props.db.auth.signOut().catch(() => undefined);
    window.location.replace("/app?deleted=1");
  };

  if (!open) {
    return (
      <p>
        <button className="link-btn danger" onClick={() => setOpen(true)}>
          Delete my account
        </button>
      </p>
    );
  }
  return (
    <div className="card danger-card">
      <h3>Delete your account</h3>
      <p className="small">
        This removes your profile and your workout history from the app, now and for good. The waiver you signed is kept,
        as the gym is required to keep it. Your GymDesk membership and billing aren’t affected: cancel those in GymDesk.
      </p>
      <label className="field">
        <span>Type DELETE to confirm</span>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" />
      </label>
      {error && <p className="error">{error}</p>}
      <div className="btn-row">
        <button className="btn danger" disabled={busy || typed.trim() !== "DELETE"} onClick={() => void remove()}>
          {busy ? "Deleting…" : "Delete my account"}
        </button>
        <button className="btn secondary" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
