"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppShell } from "@/components/nav/AppShell";
import { useStaffDb } from "@/components/coach/useStaffDb";
import { GYM_ID, errorText } from "@/lib/db";
import type { MemberListRow } from "@/lib/members";
import { addDays, gymToday } from "@/lib/library";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_NAME_LENGTH,
  MAX_NOTE_LENGTH,
  PROGRAM_WEEKS,
  checkDraft,
  copyWeek,
  endOf,
  loadProgram,
  longDate,
  nextStart,
  plannedDays,
  saveProgram,
  shortDate,
  type ProgramDay,
  type ProgramDraft,
} from "@/lib/programs";

type WorkoutOption = {
  id: string;
  name: string;
  audience: "class" | "home";
  current_version: number | null;
  unpublished_changes: boolean;
};
/**
 * Someone who can follow a program. `id` is a user id for members who have
 * signed in; for those who haven't it is "email:<address>", and the program
 * waits for them by email.
 */
type MemberOption = { id: string; name: string; email: string; paused: boolean; waiting: boolean };

const EMAIL_KEY = "email:";

/**
 * Members who can follow a program: those who have signed in and are still
 * with the gym, plus people with access on the roster who haven't signed in yet.
 */
function memberOptions(rows: MemberListRow[]): MemberOption[] {
  const out: MemberOption[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const name = r.full_name?.trim() || r.email || "Member";
    if (r.user_id && (r.status === "active" || r.status === "paused")) {
      out.push({ id: r.user_id, name, email: r.email ?? "", paused: r.status === "paused", waiting: false });
      if (r.email) seen.add(r.email.toLowerCase());
    }
  }
  for (const r of rows) {
    const email = r.email?.toLowerCase();
    if (!r.user_id && r.gymdesk_active && email && !seen.has(email)) {
      seen.add(email);
      out.push({ id: EMAIL_KEY + email, name: r.full_name?.trim() || email, email, paused: false, waiting: true });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

export default function EditProgramPage() {
  const staff = useStaffDb();
  return (
    <AppShell active="/programs" className="page coach programs">
      <p className="back-link">
        <Link href="/programs">← All programs</Link>
      </p>
      {staff.state === "loading" && <p className="muted">Loading…</p>}
      {staff.state === "signed-out" && (
        <p>
          <Link href="/login">Sign in</Link> as a coach to plan programs.
        </p>
      )}
      {staff.state === "no-access" && <p className="muted">Only coaches can plan training programs.</p>}
      {staff.state === "ready" && <ProgramEditor db={staff.db} />}
    </AppShell>
  );
}

function ProgramEditor({ db }: { db: SupabaseClient }) {
  const router = useRouter();
  const [draft, setDraft] = useState<ProgramDraft | null>(null);
  const [today, setToday] = useState<string | null>(null);
  const [workouts, setWorkouts] = useState<WorkoutOption[]>([]);
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [memberSearch, setMemberSearch] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const id = params.get("id");
        const copy = params.get("copy");
        const [t, w, m, existing] = await Promise.all([
          gymToday(db),
          db
            .from("workouts")
            .select("id, name, audience, current_version, unpublished_changes")
            .eq("organization_id", GYM_ID)
            .is("archived_at", null)
            .order("name"),
          db.rpc("member_list", { p_org: GYM_ID }),
          id || copy ? loadProgram(db, (id ?? copy)!) : Promise.resolve(null),
        ]);
        if (w.error) throw w.error;
        if (m.error) throw m.error;
        setToday(t);
        setWorkouts((w.data ?? []) as WorkoutOption[]);
        setMembers(memberOptions((m.data ?? []) as MemberListRow[]));
        if ((id || copy) && !existing) {
          setError("That program no longer exists.");
          return;
        }
        if (existing && id) {
          setDraft({ ...existing, id: existing.id });
        } else if (existing) {
          setDraft({
            id: null,
            name: `Copy of ${existing.name}`.slice(0, MAX_NAME_LENGTH),
            description: existing.description,
            starts_on: nextStart(t),
            weeks: existing.weeks,
            days: existing.days,
            members: existing.members,
            invites: existing.invites,
          });
          setDirty(true);
        } else {
          setDraft({ id: null, name: "", description: "", starts_on: nextStart(t), weeks: PROGRAM_WEEKS, days: [], members: [], invites: [] });
        }
      } catch (e) {
        setError(errorText(e));
      }
    })();
  }, [db]);

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const byDay = useMemo(() => new Map((draft?.days ?? []).map((d) => [d.day, d])), [draft]);

  if (!draft) return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;

  const update = (patch: Partial<ProgramDraft>) => {
    setDraft({ ...draft, ...patch });
    setDirty(true);
  };

  const setDay = (day: number, patch: Partial<ProgramDay>) => {
    const current = byDay.get(day) ?? { day, workout_id: null, note: "" };
    const others = draft.days.filter((d) => d.day !== day);
    update({ days: [...others, { ...current, ...patch }].sort((a, b) => a.day - b.day) });
  };

  const known = new Set(workouts.map((w) => w.id));
  const classWorkouts = workouts.filter((w) => w.audience === "class");
  const homeWorkouts = workouts.filter((w) => w.audience === "home");
  const total = draft.days.filter((d) => d.workout_id).length;
  // Planned workouts whose saved edits members won't get until they're published.
  const plannedIds = new Set(draft.days.map((d) => d.workout_id).filter(Boolean));
  const unpublished = workouts.filter((w) => w.unpublished_changes && plannedIds.has(w.id));
  const problem = checkDraft(draft);
  const chosen = new Set([...draft.members, ...draft.invites.map((e) => EMAIL_KEY + e)]);
  const toggleMember = (id: string, on: boolean) => {
    const toggle = (list: string[], v: string) => (on ? [...list.filter((x) => x !== v), v] : list.filter((x) => x !== v));
    if (id.startsWith(EMAIL_KEY)) update({ invites: toggle(draft.invites, id.slice(EMAIL_KEY.length)) });
    else update({ members: toggle(draft.members, id) });
  };
  const q = memberSearch.trim().toLowerCase();
  const memberMatches = members.filter((m) => !q || m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q));
  // Followers who aren't in the list any more (left the gym) are dropped on save by the database.

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      await saveProgram(db, { ...draft, days: plannedDays(draft.days) });
      setDirty(false);
      router.push("/programs");
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  }

  const option = (w: WorkoutOption) => (
    <option key={w.id} value={w.id}>
      {w.name}
      {w.current_version ? (w.unpublished_changes ? " (unpublished changes)" : "") : " (draft)"}
    </option>
  );

  return (
    <form
      className="program-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h1>{draft.id ? "Edit program" : "New program"}</h1>

      <div className="card program-details">
        <label className="field program-name">
          <span>Name</span>
          <input
            value={draft.name}
            maxLength={MAX_NAME_LENGTH}
            onChange={(e) => update({ name: e.target.value })}
            placeholder="e.g. January fight camp"
            required
          />
        </label>
        <label className="field">
          <span>Start date</span>
          <input type="date" value={draft.starts_on} onChange={(e) => update({ starts_on: e.target.value })} required />
        </label>
        <div className="field">
          <span>End date</span>
          <p className="program-end">
            {draft.starts_on ? longDate(endOf(draft.starts_on, draft.weeks)) : "—"}
            <span className="muted small"> · {draft.weeks} weeks</span>
          </p>
        </div>
        <label className="field program-desc-field">
          <span>Description (optional)</span>
          <textarea
            value={draft.description}
            maxLength={MAX_DESCRIPTION_LENGTH}
            rows={2}
            onChange={(e) => update({ description: e.target.value })}
            placeholder="Who it's for and what it builds"
          />
        </label>
      </div>

      <div className="card program-members">
        <div className="program-week-head">
          <h2>Members following this program</h2>
          <span className="muted small">{members.filter((m) => chosen.has(m.id)).length} chosen</span>
        </div>
        <p className="muted small">
          They’ll see it under My program in the app and can play every workout in it, class workouts included. Members
          who haven’t signed in yet get it as soon as they do.
        </p>
        {members.length === 0 ? (
          <p className="muted small">
            No members yet. Sync from GymDesk or add members by hand on the <Link href="/coach#members">Members</Link> page.
          </p>
        ) : (
          <>
            {members.length > 8 && (
              <input
                className="program-member-search"
                type="search"
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                placeholder="Search members"
                aria-label="Search members"
              />
            )}
            <ul className="program-member-list">
              {memberMatches.map((m) => (
                <li key={m.id}>
                  <label>
                    <input type="checkbox" checked={chosen.has(m.id)} onChange={(e) => toggleMember(m.id, e.target.checked)} />
                    <span>
                      <strong>{m.name}</strong>
                      {m.email && m.email !== m.name && <span className="muted small"> · {m.email}</span>}
                      {m.paused && <span className="muted small"> · paused</span>}
                      {m.waiting && <span className="muted small"> · not signed in yet</span>}
                    </span>
                  </label>
                </li>
              ))}
              {memberMatches.length === 0 && <li className="muted small">No one matches.</li>}
            </ul>
          </>
        )}
      </div>

      {workouts.length === 0 && (
        <p className="muted">
          No workouts yet. <Link href="/builder">Build one</Link> or <Link href="/paste">paste one</Link> first, then come back to
          plan the weeks. You can still add notes to days.
        </p>
      )}

      <div className="program-weeks">
        {Array.from({ length: draft.weeks }, (_, week) => {
          const first = week * 7;
          const weekStart = draft.starts_on ? addDays(draft.starts_on, first) : null;
          const inWeek = draft.days.filter((d) => d.day >= first && d.day < first + 7 && d.workout_id).length;
          return (
            <section key={week} className="card program-week">
              <div className="program-week-head">
                <h2>
                  Week {week + 1}
                  {weekStart && (
                    <span className="muted small">
                      {" "}
                      · {shortDate(weekStart)} – {shortDate(addDays(weekStart, 6))}
                    </span>
                  )}
                </h2>
                <span className="muted small">
                  {inWeek} workout{inWeek === 1 ? "" : "s"}
                </span>
                {week > 0 && (
                  <button
                    type="button"
                    className="link-btn small"
                    onClick={() => update({ days: copyWeek(draft.days, week - 1, week) })}
                  >
                    Same as week {week}
                  </button>
                )}
              </div>
              <ol className="program-days">
                {Array.from({ length: 7 }, (_, i) => {
                  const day = first + i;
                  const date = draft.starts_on ? addDays(draft.starts_on, day) : null;
                  const entry = byDay.get(day);
                  const workoutId = entry?.workout_id ?? "";
                  return (
                    <li key={day} className={`program-day${date && date === today ? " is-today" : ""}${workoutId ? " has-workout" : ""}`}>
                      <span className="program-day-date">
                        {date ? shortDate(date) : `Day ${day + 1}`}
                        {date === today && <span className="program-today">Today</span>}
                      </span>
                      <select
                        aria-label={`Workout for ${date ? shortDate(date) : `day ${day + 1}`}`}
                        value={workoutId}
                        onChange={(e) => setDay(day, { workout_id: e.target.value || null })}
                      >
                        <option value="">No workout</option>
                        {workoutId && !known.has(workoutId) && <option value={workoutId}>(removed workout)</option>}
                        {classWorkouts.length > 0 && <optgroup label="Class workouts">{classWorkouts.map(option)}</optgroup>}
                        {homeWorkouts.length > 0 && <optgroup label="Home workouts">{homeWorkouts.map(option)}</optgroup>}
                      </select>
                      <input
                        aria-label={`Note for ${date ? shortDate(date) : `day ${day + 1}`}`}
                        value={entry?.note ?? ""}
                        maxLength={MAX_NOTE_LENGTH}
                        placeholder="Note (e.g. Rest, Run 3 mi)"
                        onChange={(e) => setDay(day, { note: e.target.value })}
                      />
                    </li>
                  );
                })}
              </ol>
            </section>
          );
        })}
      </div>

      {unpublished.length > 0 && (
        <div className="card program-unpublished">
          <p>
            <span className="pill warn">unpublished changes</span> Members still get the last published version of{" "}
            {unpublished.length === 1 ? "this workout" : "these workouts"}. Open {unpublished.length === 1 ? "it" : "each one"} and
            click Publish new version:
          </p>
          <ul>
            {unpublished.map((w) => (
              <li key={w.id}>
                <Link href={`/builder?workout=${w.id}`} target="_blank" rel="noopener">
                  {w.name}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && <p className="error">{error}</p>}
      <div className="program-savebar">
        <span className="muted small">
          {total} workout{total === 1 ? "" : "s"} planned{dirty ? " · unsaved changes" : ""}
        </span>
        <div>
          <Link
            className="btn secondary"
            href="/programs"
            onClick={(e) => {
              if (dirty && !window.confirm("Leave without saving your changes?")) e.preventDefault();
            }}
          >
            Cancel
          </Link>
          <button className="btn" disabled={saving || !!problem} title={problem ?? undefined}>
            {saving ? "Saving…" : draft.id ? "Save changes" : "Create program"}
          </button>
        </div>
      </div>
    </form>
  );
}
