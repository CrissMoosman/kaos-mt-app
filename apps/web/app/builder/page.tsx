"use client";

import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  FOCUS_OPTIONS,
  workoutFocus,
  blockColor,
  blockDurationSec,
  blockFromPreset,
  formatClock,
  inferEquipment,
  lintWorkout,
  moveItem,
  newBlockId,
  restAfterSec,
  summarize,
  type Block,
  type BlockExercise,
  type Workout,
  type WorkoutWarning,
  applyGlossary,
  mergeGlossary,
  type GlossaryEntry,
} from "@kaos/engine";
import { hasSupabase, supabase } from "@/lib/supabase";
import { loadWorkout, saveWorkout } from "@/lib/storage";
import {
  GYM_ID,
  createExercise,
  errorText,
  loadLibrary,
  saveAndPublish,
  saveBodyweight,
  saveDraft,
  type Audience,
  type ExerciseRow,
  type WorkoutRow,
} from "@/lib/db";
import { loadCategories, type Category } from "@/lib/library";
import { loadAbbreviations } from "@/lib/abbreviations";
import { formatDuration } from "@/lib/duration";
import { BlockEditor } from "@/components/builder/BlockEditor";
import { AddBlock, type TemplateRow } from "@/components/builder/AddBlock";
import { DragHandle, SortableList } from "@/components/builder/Sortable";
import { Sheet, useIsPhone } from "@/components/builder/Sheet";
import { MenuButton } from "@/components/nav/AppShell";
import { Logo } from "@/components/brand/Logo";
import { UnpublishedPill } from "@/components/coach/UnpublishedPill";

type Load = "loading" | "signed-out" | "ready";
type Msg = { ok: boolean; text: string } | null;
type HistoryRow = {
  id: string;
  version: number;
  published_at: string;
  published_by_email: string | null;
  total_ms: number;
  work_intervals: number;
};
/** What the middle column (desktop) or the bottom sheet (phone) shows. */
type Panel = "block" | "add" | "details" | null;

const EMPTY: Workout = { id: "new", name: "", blocks: [] };

export default function BuilderPage() {
  const phone = useIsPhone();
  const [load, setLoad] = useState<Load>("loading");
  const [workoutId, setWorkoutId] = useState<string | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  /** The saved draft differs from the published version members get. */
  const [unpublished, setUnpublished] = useState(false);
  const [workout, setWorkout] = useState<Workout>(EMPTY);
  /** The gym's abbreviations, so a saved workout carries the meanings its names use. */
  const [gymTerms, setGymTerms] = useState<GlossaryEntry[]>([]);
  const [audience, setAudience] = useState<Audience>("class");
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [panel, setPanel] = useState<Panel>("block");
  const [library, setLibrary] = useState<ExerciseRow[]>([]);
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  const loadHistory = useCallback(async (id: string) => {
    const { data } = await supabase().rpc("workout_history", { p_workout_id: id });
    setHistory((data ?? []) as HistoryRow[]);
  }, []);

  // Open a saved workout (?workout=), a copy of one (?duplicate=), or what the paste page sent (?from=paste).
  useEffect(() => {
    if (!hasSupabase()) {
      setLoad("signed-out");
      return;
    }
    const db = supabase();
    void (async () => {
      const { data } = await db.auth.getSession();
      const user = data.session?.user;
      if (!user || user.is_anonymous) {
        setLoad("signed-out");
        return;
      }
      const m = await db.from("organization_members").select("role").eq("organization_id", GYM_ID).eq("user_id", user.id).maybeSingle();
      if (m.data?.role !== "admin" && m.data?.role !== "coach") {
        setLoad("signed-out");
        return;
      }
      try {
        const [lib, tpl, cats, terms] = await Promise.all([
          loadLibrary(db),
          db.from("block_templates").select("id, name, block").eq("organization_id", GYM_ID).is("archived_at", null).order("name"),
          loadCategories(db),
          loadAbbreviations(db).catch(() => []),
        ]);
        setGymTerms(terms.map(({ term, meaning }) => ({ term, meaning })));
        setLibrary(lib);
        setCategories(cats);
        setTemplates((tpl.data ?? []) as TemplateRow[]);

        const params = new URLSearchParams(window.location.search);
        const openId = params.get("workout") ?? params.get("duplicate");
        if (openId) {
          const { data: row, error } = await db.from("workouts").select("*, unpublished_changes").eq("id", openId).single();
          if (error) throw error;
          const w = row as WorkoutRow;
          setAudience(w.audience);
          setCategoryId(w.category_id);
          if (params.get("duplicate")) {
            setWorkout(withFreshIds({ ...w.draft, name: `Copy of ${w.name}` }));
            setDirty(true);
          } else {
            setWorkoutId(w.id);
            setVersion(w.current_version);
            setUnpublished(w.unpublished_changes ?? false);
            setWorkout(w.draft);
            void loadHistory(w.id);
          }
          setPanel(window.matchMedia("(max-width: 760px)").matches ? null : "block");
        } else if (params.get("from") === "paste") {
          setWorkout(withFreshIds(loadWorkout()));
          setDirty(true);
          setPanel(window.matchMedia("(max-width: 760px)").matches ? null : "block");
        } else {
          setPanel("add");
        }
      } catch (e) {
        setMsg({ ok: false, text: errorText(e) });
      }
      setLoad("ready");
    })();
  }, [loadHistory]);

  // Don't lose work by closing the tab.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // After the first save (or opening a copy), the address points at the saved workout.
  useEffect(() => {
    if (!workoutId) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("workout") !== workoutId) {
      url.search = `?workout=${workoutId}`;
      window.history.replaceState(null, "", url.toString());
    }
  }, [workoutId]);

  const summary = useMemo(() => summarize(workout), [workout]);
  const warnings = useMemo(() => {
    const list = lintWorkout(workout, { audience });
    if (!workout.name.trim()) list.unshift({ level: "error", message: "Give the workout a name." });
    return list;
  }, [workout, audience]);
  const errors = warnings.filter((w) => w.level === "error");

  const edit = useCallback((f: (w: Workout) => Workout) => {
    setWorkout((w) => f(w));
    setDirty(true);
    setMsg(null);
  }, []);

  const setBlocks = (blocks: Block[]) => edit((w) => ({ ...w, blocks }));
  const updateBlock = (i: number, patch: Partial<Block>) =>
    edit((w) => ({ ...w, blocks: w.blocks.map((b, j) => (j === i ? { ...b, ...patch } : b)) }));
  const updateExercise = (bi: number, ei: number, patch: Partial<BlockExercise>) =>
    edit((w) => ({
      ...w,
      blocks: w.blocks.map((b, j) =>
        j === bi ? { ...b, exercises: b.exercises.map((e, k) => (k === ei ? { ...e, ...patch } : e)) } : b,
      ),
    }));

  const insertBlock = (block: Block, position?: number) => {
    // On a phone "+ Add block" sits under the list, so new blocks go last;
    // on a desktop they go after the selected block.
    const at = position ?? (phone || workout.blocks.length === 0 ? workout.blocks.length : Math.min(selected + 1, workout.blocks.length));
    setBlocks([...workout.blocks.slice(0, at), block, ...workout.blocks.slice(at)]);
    setSelected(at);
    setPanel("block");
  };

  const openBlock = (i: number) => {
    setSelected(i);
    setPanel("block");
  };

  const pickExercise = (bi: number, ei: number, e: ExerciseRow) =>
    updateExercise(bi, ei, {
      name: e.name,
      exerciseId: e.id,
      equipment: e.equipment,
      bodyweightAlternative: e.bodyweight ?? undefined,
    });

  const createAndPick = async (bi: number, ei: number, name: string) => {
    try {
      const created = await createExercise(supabase(), name, inferEquipment(name));
      setLibrary((lib) => [...lib, created].sort((a, b) => a.name.localeCompare(b.name)));
      pickExercise(bi, ei, created);
      setMsg({ ok: true, text: `Added “${created.name}” to the exercise library.` });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    }
  };

  // Remember a bodyweight version in the library, so it's filled in next time.
  const rememberBodyweight = async (exercise: BlockExercise) => {
    if (!exercise.exerciseId) return;
    const libEntry = library.find((e) => e.id === exercise.exerciseId);
    const text = exercise.bodyweightAlternative?.trim() ?? "";
    if (!libEntry || (libEntry.bodyweight ?? "") === text) return;
    try {
      await saveBodyweight(supabase(), exercise.exerciseId, text);
      setLibrary((lib) => lib.map((e) => (e.id === exercise.exerciseId ? { ...e, bodyweight: text || null } : e)));
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    }
  };

  const saveTemplate = async (block: Block) => {
    const name = window.prompt("Name for this saved block", block.name)?.trim();
    if (!name) return;
    try {
      const db = supabase();
      const { data: auth } = await db.auth.getUser();
      const { id: _id, ...rest } = block;
      const { data, error } = await db
        .from("block_templates")
        .insert({ organization_id: GYM_ID, name, block: rest, created_by: auth.user?.id })
        .select("id, name, block")
        .single();
      if (error) throw error;
      setTemplates((t) => [...t, data as TemplateRow].sort((a, b) => a.name.localeCompare(b.name)));
      setMsg({ ok: true, text: `Saved “${name}”. It’s under Saved blocks when you add a block.` });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    }
  };

  const archiveTemplate = async (t: TemplateRow) => {
    if (!window.confirm(`Remove the saved block “${t.name}”? Workouts that use it keep their copy.`)) return;
    const { error } = await supabase().from("block_templates").update({ archived_at: new Date().toISOString() }).eq("id", t.id);
    if (error) setMsg({ ok: false, text: errorText(error) });
    else setTemplates((list) => list.filter((x) => x.id !== t.id));
  };

  const openVersion = async (h: HistoryRow) => {
    if (dirty && !window.confirm("Replace your unsaved changes with this version?")) return;
    const { data, error } = await supabase().from("workout_versions").select("data").eq("id", h.id).single();
    if (error || !data) {
      setMsg({ ok: false, text: errorText(error ?? "Version not found") });
      return;
    }
    setWorkout(data.data as Workout);
    setSelected(0);
    setDirty(true);
    setPanel(phone ? null : "block");
    setMsg({ ok: true, text: `Opened version ${h.version}. Publish to make it the latest version again.` });
  };

  /** The workout's own meanings win over the gym's; terms it no longer uses drop out. */
  const withKey = (w: Workout): Workout => applyGlossary(w, mergeGlossary(gymTerms, w.glossary ?? []));

  const save = async (publish: boolean) => {
    setBusy(true);
    setMsg(null);
    const w = withKey({ ...workout, name: workout.name.trim() });
    try {
      if (publish) {
        const r = await saveAndPublish(supabase(), w, workoutId, audience, categoryId);
        setWorkoutId(r.workoutId);
        setVersion(r.version.version);
        setUnpublished(false);
        void loadHistory(r.workoutId);
        setMsg({ ok: true, text: `Published version ${r.version.version}. It’s ready to show on a TV from the coach page.` });
      } else {
        const id = await saveDraft(supabase(), w, audience, workoutId, categoryId);
        setWorkoutId(id);
        const flag = await supabase().from("workouts").select("unpublished_changes").eq("id", id).single();
        const pending = Boolean(version && flag.data?.unpublished_changes);
        setUnpublished(pending);
        setMsg({
          ok: true,
          text: pending
            ? "Draft saved. Members still get the published version until you click Publish new version."
            : "Draft saved.",
        });
      }
      setWorkout(w);
      setDirty(false);
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    }
    setBusy(false);
  };

  const preview = (speed: number) => {
    saveWorkout(withKey({ ...workout, name: workout.name || "Preview" }));
    window.open(`/tv/local?speed=${speed}`, "kaos-preview");
  };

  if (load === "loading") return <main className="page" />;
  if (load === "signed-out") {
    return (
      <main className="page narrow">
        <p className="brand">KAOSMT</p>
        <h1>Workout builder</h1>
        <p>
          <Link className="btn" href="/login?next=/builder">
            Sign in as a coach
          </Link>
        </p>
      </main>
    );
  }

  const block = workout.blocks[selected];

  const blockList = (
    <SortableList
      className="block-list"
      label="this block"
      ids={workout.blocks.map((b) => b.id)}
      onMove={(from, to) => {
        setBlocks(moveItem(workout.blocks, from, to));
        if (selected === from) setSelected(to);
      }}
    >
      {(_id, i, handle) => {
        const b = workout.blocks[i]!;
        const rest = restAfterSec(workout, i);
        const issues = warnings.filter((w) => w.blockIndex === i && w.level === "error").length;
        return (
          <>
            <div className={i === selected && panel === "block" && !phone ? "block-item on" : "block-item"} style={{ borderLeftColor: b.color ?? blockColor(b.name) }}>
              <DragHandle handle={handle} label={`Drag block ${i + 1}, ${b.name}`} />
              <button className="block-open" onClick={() => openBlock(i)}>
                <span className="bi-name">
                  {i + 1}. {b.name || "Unnamed"}
                  {issues > 0 && <span className="bi-issue"> · needs attention</span>}
                </span>
                <span className="bi-shape">
                  {formatClock(blockDurationSec(b) * 1000)} · {shape(b)}
                </span>
                {b.type !== "rest" && <span className="bi-ex">{b.exercises.map((e) => e.name || "…").join(" · ")}</span>}
              </button>
            </div>
            {rest > 0 && <div className="bi-rest">+ {formatDuration(rest)} rest</div>}
          </>
        );
      }}
    </SortableList>
  );

  const editor = block ? (
    <BlockEditor
      key={block.id}
      block={block}
      index={selected}
      count={workout.blocks.length}
      library={library}
      audience={audience}
      autoRest={workout.autoRestSec}
      onChange={(patch) => updateBlock(selected, patch)}
      onPick={(ei, e) => pickExercise(selected, ei, e)}
      onCreate={(ei, name) => void createAndPick(selected, ei, name)}
      onBodyweightDone={(e) => void rememberBodyweight(e)}
      onMove={(to) => {
        setBlocks(moveItem(workout.blocks, selected, to));
        setSelected(to);
      }}
      onDuplicate={() => insertBlock({ ...block, id: newBlockId(), exercises: block.exercises.map((e) => ({ ...e })) }, selected + 1)}
      onDelete={() => {
        setBlocks(workout.blocks.filter((_, j) => j !== selected));
        setSelected(Math.max(0, selected - 1));
        if (phone) setPanel(null);
      }}
      onSaveTemplate={() => void saveTemplate(block)}
    />
  ) : null;

  const addBlock = (
    <AddBlock
      templates={templates}
      onPreset={(id) => insertBlock(blockFromPreset(id))}
      onTemplate={(t) => insertBlock({ ...structuredClone(t.block), id: newBlockId() })}
      onArchiveTemplate={(t) => void archiveTemplate(t)}
    />
  );

  const focusPicker = audience === "home" && (
    <div className="focus-picker">
      <h3>Focus</h3>
      <p className="muted small">Members filter home workouts by these.</p>
      <div className="filter-row">
        {FOCUS_OPTIONS.map((f) => {
          const on = workoutFocus(workout).includes(f);
          return (
            <button
              key={f}
              type="button"
              className={`chip${on ? " on" : ""}`}
              aria-pressed={on}
              onClick={() =>
                edit((w) => {
                  const now = workoutFocus(w).filter((x) => x !== f);
                  const focus = on ? now : workoutFocus({ ...w, focus: [...now, f] });
                  const { focus: _old, ...rest } = w;
                  return focus.length ? { ...rest, focus } : rest;
                })
              }
            >
              {f}
            </button>
          );
        })}
      </div>
    </div>
  );

  const details = (
    <Details
      summary={summary}
      warnings={warnings}
      onWarning={(i) => openBlock(i)}
      canPreview={workout.blocks.length > 0}
      onPreview={preview}
      history={history}
      currentVersion={version}
      onOpenVersion={(h) => void openVersion(h)}
    />
  );

  const headerControls = (
    <>
      <input
        className="title-input"
        aria-label="Workout name"
        placeholder="Workout name"
        value={workout.name}
        onChange={(e) => edit((w) => ({ ...w, name: e.target.value }))}
      />
      <select
        aria-label="Who it’s for"
        value={audience}
        onChange={(e) => {
          setAudience(e.target.value as Audience);
          setDirty(true);
        }}
      >
        <option value="class">Gym class</option>
        <option value="home">Home workout</option>
      </select>
      {audience === "home" && (
        <select
          aria-label="Library category"
          value={categoryId ?? ""}
          onChange={(e) => {
            setCategoryId(e.target.value || null);
            setDirty(true);
          }}
        >
          <option value="">{categories.length ? "No category" : "No categories yet"}</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      )}
      <span className="muted small">
        {version ? `Version ${version}` : "Not published"}
        {dirty ? " · unsaved" : ""}
      </span>
      {version && unpublished && !dirty && <UnpublishedPill />}
    </>
  );

  // Why Publish is greyed out, shown beside it rather than only on hover.
  // Not on a blank new workout, where "add a block" would only nag.
  const firstError = errors[0];
  const publishBlocker = firstError && (workout.blocks.length > 0 || version) && (
    <p className="publish-blocker" role="status">
      <strong>Can’t publish yet:</strong> {firstError.message}
      {errors.length > 1 && <span className="muted"> ({errors.length} to fix)</span>}
      {firstError.blockIndex !== undefined && (
        <>
          {" "}
          <button className="link-btn" onClick={() => openBlock(firstError.blockIndex!)}>
            Show me
          </button>
        </>
      )}
    </p>
  );

  const saveButtons = (
    <>
      <button className="btn secondary" disabled={busy || !workout.name.trim()} onClick={() => save(false)}>
        Save draft
      </button>
      <button className="btn" disabled={busy || errors.length > 0} onClick={() => save(true)} title={errors[0]?.message}>
        {version ? "Publish new version" : "Publish"}
      </button>
    </>
  );

  /* ---------- Phone: one list, bottom sheets, sticky save bar ---------- */
  if (phone) {
    const sheetTitle =
      panel === "add" ? "Add a block" : panel === "details" ? "Totals, warnings and versions" : block ? `Block ${selected + 1}` : "";
    return (
      <main className="builder phone">
        <header className="builder-head">
          <MenuButton active="/builder" />
          <Link className="brand head-brand" href="/coach">
            <Logo size={28} />
          </Link>
          {headerControls}
        </header>
        <button className="phone-summary" onClick={() => setPanel("details")}>
          <strong>{formatClock(summary.totalMs)}</strong> · {summary.workIntervals} intervals
          {errors.length > 0 ? (
            <span className="ps-errors"> · {errors.length} to fix</span>
          ) : warnings.length > 0 ? (
            <span className="ps-warn"> · {warnings.length} warning{warnings.length > 1 ? "s" : ""}</span>
          ) : (
            <span className="ok"> · ready</span>
          )}
          <span className="ps-more">Details ›</span>
        </button>
        {msg && <p className={msg.ok ? "ok builder-msg" : "error builder-msg"}>{msg.text}</p>}
        {publishBlocker}

        {workout.blocks.length === 0 && <p className="muted">No blocks yet. Add one to start.</p>}
        {blockList}
        <button className="btn wide" onClick={() => setPanel("add")}>
          + Add block
        </button>
        {focusPicker}

        <div className="save-bar">{saveButtons}</div>

        {panel === "add" && (
          <Sheet title={sheetTitle} onClose={() => setPanel(null)}>
            {addBlock}
          </Sheet>
        )}
        {panel === "block" && editor && (
          <Sheet title={sheetTitle} onClose={() => setPanel(null)}>
            {editor}
          </Sheet>
        )}
        {panel === "details" && (
          <Sheet title={sheetTitle} onClose={() => setPanel(null)}>
            {details}
          </Sheet>
        )}
      </main>
    );
  }

  /* ---------- Desktop: three columns ---------- */
  return (
    <main className="builder">
      <header className="builder-head">
        <MenuButton active="/builder" />
        <Link className="brand head-brand" href="/coach">
          <Logo size={28} />
        </Link>
        {headerControls}
        <span className="head-actions">{saveButtons}</span>
      </header>
      {msg && <p className={msg.ok ? "ok builder-msg" : "error builder-msg"}>{msg.text}</p>}
      {publishBlocker}

      <div className="builder-grid">
        <section className="col blocks-col">
          <h2>Blocks</h2>
          {blockList}
          <button className="btn secondary wide" onClick={() => setPanel("add")}>
            + Add block
          </button>
        </section>

        <section className="col edit-col">
          {panel === "add" || !editor ? (
            <>
              <h2>Add a block</h2>
              {addBlock}
              {workout.blocks.length > 0 && (
                <button className="link-btn" onClick={() => setPanel("block")}>
                  Cancel
                </button>
              )}
            </>
          ) : (
            editor
          )}
        </section>

        <aside className="col side-col">
          {focusPicker}
          {details}
        </aside>
      </div>
    </main>
  );
}

function Details(props: {
  summary: ReturnType<typeof summarize>;
  warnings: WorkoutWarning[];
  onWarning: (blockIndex: number) => void;
  canPreview: boolean;
  onPreview: (speed: number) => void;
  history: HistoryRow[];
  currentVersion: number | null;
  onOpenVersion: (h: HistoryRow) => void;
}): React.ReactElement {
  const { summary, warnings } = props;
  return (
    <div className="details">
      <div className="summary side-summary">
        <div>
          <strong>{formatClock(summary.totalMs)}</strong> total
        </div>
        <div>
          <strong>{formatClock(summary.workMs)}</strong> work
        </div>
        <div>
          <strong>{formatClock(summary.restMs)}</strong> rest
        </div>
        <div>
          <strong>{summary.workIntervals}</strong> intervals
        </div>
      </div>
      <p className="muted small">Equipment: {summary.equipment.length ? summary.equipment.join(", ") : "none"}</p>

      {warnings.length > 0 ? (
        <ul className="lint">
          {warnings.map((w, i) => (
            <li key={i} className={w.level}>
              {w.blockIndex !== undefined ? (
                <button className="link-btn" onClick={() => props.onWarning(w.blockIndex!)}>
                  {w.message}
                </button>
              ) : (
                w.message
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="ok small">Ready to publish.</p>
      )}

      <h2>Preview on TV</h2>
      <p className="muted small">Opens the TV screen in another tab, sped up so you can check every transition.</p>
      <button className="btn secondary" disabled={!props.canPreview} onClick={() => props.onPreview(10)}>
        10× speed
      </button>
      <button className="btn secondary" disabled={!props.canPreview} onClick={() => props.onPreview(30)}>
        30× speed
      </button>
      <button className="btn secondary" disabled={!props.canPreview} onClick={() => props.onPreview(1)}>
        Real time
      </button>

      {props.history.length > 0 && (
        <>
          <h2>Versions</h2>
          <ol className="versions">
            {props.history.map((h) => (
              <li key={h.id}>
                <div>
                  <strong>Version {h.version}</strong>
                  {h.version === props.currentVersion && <span className="muted small"> · latest</span>}
                  <div className="muted small">
                    {new Date(h.published_at).toLocaleString()} · {h.published_by_email ?? "unknown"} · {formatClock(h.total_ms)}
                  </div>
                </div>
                <button className="link-btn small" onClick={() => props.onOpenVersion(h)}>
                  Open
                </button>
              </li>
            ))}
          </ol>
        </>
      )}

      <h2>Other ways in</h2>
      <p className="small">
        <Link href="/paste">Paste a workout as text</Link>
      </p>
    </div>
  );
}

function shape(b: Block): string {
  if (b.type === "rest") return "rest";
  const n = b.exercises.length;
  const same = b.exercises.every((e) => e.workSec === undefined);
  const base = same ? `${n} × ${formatDuration(b.workSec)}` : `${n} exercises`;
  return b.rounds > 1 ? `${base} × ${b.rounds} rounds` : base;
}

/** Copies get new block ids so they never clash with the original's. */
function withFreshIds(w: Workout): Workout {
  return { ...w, id: "new", blocks: w.blocks.map((b) => ({ ...b, id: newBlockId() })) };
}
