"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppShell } from "@/components/nav/AppShell";
import { useStaffDb } from "@/components/coach/useStaffDb";
import { errorText } from "@/lib/db";
import { gymToday } from "@/lib/library";
import {
  deleteProgram,
  loadPrograms,
  longDate,
  programStatus,
  sortPrograms,
  statusLabel,
  type Program,
} from "@/lib/programs";

export default function ProgramsPage() {
  const staff = useStaffDb();
  return (
    <AppShell active="/programs" className="page coach programs">
      {staff.state === "loading" && <p className="muted">Loading…</p>}
      {staff.state === "signed-out" && (
        <p>
          <Link href="/login">Sign in</Link> as a coach to plan programs.
        </p>
      )}
      {staff.state === "no-access" && <p className="muted">Only coaches can plan training programs.</p>}
      {staff.state === "ready" && <ProgramList db={staff.db} />}
    </AppShell>
  );
}

function ProgramList({ db }: { db: SupabaseClient }) {
  const [programs, setPrograms] = useState<Program[] | null>(null);
  const [today, setToday] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [t, list] = await Promise.all([gymToday(db), loadPrograms(db)]);
      setToday(t);
      setPrograms(sortPrograms(list, t));
    } catch (e) {
      setError(errorText(e));
    }
  }, [db]);

  useEffect(() => {
    void load();
  }, [load]);

  async function remove(p: Program) {
    if (!window.confirm(`Delete “${p.name}”? Its schedule goes with it. The workouts themselves stay.`)) return;
    try {
      await deleteProgram(db, p.id);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <>
      <div className="section-head">
        <h1>Training programs</h1>
        <Link className="btn" href="/programs/edit">
          New program
        </Link>
      </div>
      <p className="muted">Four-week blocks planned from your workouts.</p>
      {error && <p className="error">{error}</p>}
      {programs === null && !error && <p className="muted">Loading…</p>}
      {programs?.length === 0 && (
        <div className="card">
          <p className="muted">No programs yet. Start one and pick a workout for each training day.</p>
        </div>
      )}

      {programs && programs.length > 0 && today && (
        <div className="program-list">
          {programs.map((p) => {
            const status = programStatus(p, today);
            const workouts = p.days.filter((d) => d.workout_id).length;
            return (
              <article key={p.id} className={`card program-card is-${status.kind}`}>
                <div className="program-card-main">
                  <div className="program-card-title">
                    <Link href={`/programs/edit?id=${p.id}`}>
                      <strong>{p.name}</strong>
                    </Link>
                    <span className={`program-status is-${status.kind}`}>{statusLabel(status)}</span>
                  </div>
                  <dl className="program-dates">
                    <div>
                      <dt>Starts</dt>
                      <dd>{longDate(p.starts_on)}</dd>
                    </div>
                    <div>
                      <dt>Ends</dt>
                      <dd>{longDate(p.ends_on)}</dd>
                    </div>
                    <div>
                      <dt>Plan</dt>
                      <dd>
                        {p.weeks} weeks · {workouts} workout{workouts === 1 ? "" : "s"}
                      </dd>
                    </div>
                    <div>
                      <dt>Members</dt>
                      <dd>
                        {p.members.length + p.invites.length === 0
                          ? "None yet"
                          : p.members.length + p.invites.length}
                        {p.invites.length > 0 && <span className="muted small"> ({p.invites.length} not signed in yet)</span>}
                      </dd>
                    </div>
                  </dl>
                  {p.description && <p className="muted small program-desc">{p.description}</p>}
                </div>
                <div className="program-card-actions">
                  <Link className="btn small secondary" href={`/programs/edit?id=${p.id}`}>
                    Edit
                  </Link>
                  <Link className="btn small secondary" href={`/programs/edit?copy=${p.id}`}>
                    Duplicate
                  </Link>
                  <button className="link-btn small" onClick={() => void remove(p)}>
                    Delete
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}
