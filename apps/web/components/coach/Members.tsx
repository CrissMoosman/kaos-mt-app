"use client";

import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { GYM_ID, errorText, type Role } from "@/lib/db";
import {
  addManualMember,
  isEmail,
  rosterFromCsv,
  setManualMemberActive,
  syncRoster,
  toCsv,
  type CsvRoster,
  type MemberListRow,
  type WaiverRow,
} from "@/lib/members";

/** Coach page: members synced from GymDesk, their app access and the waiver. */
export function Members(props: { db: SupabaseClient; role: Role }) {
  const { db, role } = props;
  const [rows, setRows] = useState<MemberListRow[] | null>(null);
  const [waiver, setWaiver] = useState<WaiverRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [activity, setActivity] = useState<ActivityRow[]>([]);

  const refresh = useCallback(async () => {
    const since = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();
    const [m, w, a] = await Promise.all([
      db.rpc("member_list", { p_org: GYM_ID }),
      db.from("waivers").select("*").eq("organization_id", GYM_ID).order("version", { ascending: false }).limit(1).maybeSingle(),
      db.rpc("member_activity", { p_org: GYM_ID, p_since: since }),
    ]);
    setActivity((a.data ?? []) as ActivityRow[]);
    if (m.error ?? w.error) setError(errorText(m.error ?? w.error));
    setRows((m.data ?? []) as MemberListRow[]);
    setWaiver((w.data as WaiverRow | null) ?? null);
  }, [db]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setPaused = async (userId: string, paused: boolean) => {
    setError(null);
    const { error } = await db.rpc("set_member_paused", { p_org: GYM_ID, p_user_id: userId, p_paused: paused });
    if (error) setError(errorText(error));
    await refresh();
  };

  const setManualActive = async (r: MemberListRow, active: boolean) => {
    if (!r.email) return;
    if (!active && !window.confirm(`Turn off app access for ${r.full_name ?? r.email}?`)) return;
    setError(null);
    try {
      await setManualMemberActive(db, GYM_ID, r.email, active);
    } catch (err) {
      setError(errorText(err));
    }
    await refresh();
  };

  const signedIn = rows?.filter((r) => r.user_id) ?? [];
  const waiting = rows?.filter((r) => !r.user_id && r.gymdesk_active) ?? [];
  const lastSync = rows?.reduce<string | null>((a, r) => (r.synced_at && (!a || r.synced_at > a) ? r.synced_at : a), null);
  // Hand-added members show even before they sign in, so the coach sees them land.
  const list = showAll ? (rows ?? []) : (rows ?? []).filter((r) => r.user_id || (r.source === "manual" && r.gymdesk_active));
  const byUser = summarizeActivity(activity);
  const recent = activity.filter((a) => Date.now() - Date.parse(a.finished_at) < 7 * 24 * 3600_000).slice(0, 30);

  return (
    <section id="members">
      <div className="section-head">
        <h2>Members</h2>
      </div>
      <p className="muted">
        Members join and pay in GymDesk, then sign in to the member app at <code>/app</code> with the same email. To
        let in someone who isn’t in GymDesk, add them by hand below.
        {lastSync && <> Last GymDesk sync: {new Date(lastSync).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.</>}
      </p>
      {error && <p className="error">{error}</p>}
      {note && <p className="pill ok">{note}</p>}

      <AddMember
        db={db}
        onAdded={async (text) => {
          setNote(text);
          await refresh();
        }}
      />

      {rows && (
        <>
          <p className="muted small">
            {signedIn.length} signed in · {waiting.length} active in GymDesk but not signed in yet{" "}
            <button className="link-btn" onClick={() => setShowAll(!showAll)}>
              {showAll ? "Show signed-in only" : "Show everyone"}
            </button>
          </p>
          {list.length > 0 && (
            <table className="member-table">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>GymDesk</th>
                  <th>App access</th>
                  <th>Waiver</th>
                  <th>Last 30 days</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((r) => (
                  <tr key={r.user_id ?? r.gymdesk_member_id ?? r.email ?? ""}>
                    <td>
                      {r.full_name ?? "—"}
                      <div className="muted small">{r.email}</div>
                    </td>
                    <td>
                      {r.gymdesk_active == null ? (
                        <span className="pill warn">not on roster</span>
                      ) : r.source === "manual" ? (
                        <span className={`pill ${r.gymdesk_active ? "ok" : "bad"}`}>
                          {r.gymdesk_active ? "added by hand" : "access off"}
                        </span>
                      ) : r.gymdesk_active ? (
                        <span className="pill ok">active</span>
                      ) : (
                        <span className="pill bad">inactive</span>
                      )}
                      {r.plan && <div className="muted small">{r.plan}</div>}
                    </td>
                    <td>{r.status}</td>
                    <td>
                      {r.waiver_version ? (
                        <>
                          v{r.waiver_version}
                          {waiver && r.waiver_version < waiver.version && <span className="pill warn">needs v{waiver.version}</span>}
                        </>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {r.user_id && byUser[r.user_id] ? (
                        <>
                          {byUser[r.user_id]!.count} workout{byUser[r.user_id]!.count === 1 ? "" : "s"} · {byUser[r.user_id]!.minutes} min
                          <div className="muted small">last {when(byUser[r.user_id]!.last)}</div>
                        </>
                      ) : (
                        <span className="muted">{r.user_id ? "none" : "—"}</span>
                      )}
                    </td>
                    <td>
                      {r.source === "manual" && r.gymdesk_active && !r.user_id && (
                        <button className="link-btn danger" onClick={() => void setManualActive(r, false)}>
                          Remove
                        </button>
                      )}
                      {r.source === "manual" && r.gymdesk_active && r.user_id && r.status === "active" && (
                        <button className="link-btn danger" onClick={() => void setManualActive(r, false)}>
                          Turn off access
                        </button>
                      )}
                      {r.source === "manual" && r.gymdesk_active === false && (
                        <button className="link-btn" onClick={() => void setManualActive(r, true)}>
                          Turn access back on
                        </button>
                      )}
                      {r.source !== "manual" && r.user_id && r.status === "active" && (
                        <button className="link-btn danger" onClick={() => void setPaused(r.user_id!, true)}>
                          Pause access
                        </button>
                      )}
                      {r.user_id && r.status === "paused" && (
                        <button className="link-btn" onClick={() => void setPaused(r.user_id!, false)}>
                          Turn access back on
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      <div className="card">
        <h3>Recent training</h3>
        {recent.length === 0 ? (
          <p className="muted small">No home workouts in the last 7 days.</p>
        ) : (
          <ul className="history-list">
            {recent.map((a, i) => (
              <li key={i}>
                <div>
                  <strong>{a.full_name ?? a.email ?? "Deleted account"}</strong> · {a.workout_name}
                  <div className="muted small">
                    {when(a.finished_at)} · {Math.max(1, Math.round(a.active_ms / 60000))} min
                    {a.completed ? "" : " · stopped early"}
                    {a.no_kettlebell ? " · no kettlebell" : ""}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <RosterUpload
        db={db}
        onSynced={async (text) => {
          setNote(text);
          await refresh();
        }}
      />
      {role === "admin" && <WaiverAdmin db={db} current={waiver} onPublished={refresh} />}
      {role === "admin" && (
        <TestMember
          db={db}
          onDone={async (text) => {
            setNote(text);
            await refresh();
          }}
        />
      )}
    </section>
  );
}

function AddMember(props: { db: SupabaseClient; onAdded: (note: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [plan, setPlan] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isEmail(email)) {
      setError("Enter a valid email address.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await addManualMember(props.db, GYM_ID, { email: email.trim(), name, plan });
      const who = name.trim() || email.trim().toLowerCase();
      setEmail("");
      setName("");
      setPlan("");
      await props.onAdded(
        r.status === "already_in_gymdesk"
          ? `${who} is already an active GymDesk member, so they can sign in now.`
          : r.status === "updated"
            ? `Updated ${who}. They can sign in at /app with that email.`
            : `Added ${who}. They can sign in at /app with that email.`,
      );
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  };

  if (!open) {
    return (
      <div className="btn-row">
        <button className="btn" onClick={() => setOpen(true)}>
          + Add a member
        </button>
      </div>
    );
  }
  return (
    <form className="card add-member" onSubmit={(e) => void add(e)}>
      <h3>Add a member</h3>
      <p className="muted small">
        They’ll be able to create an account at <code>/app</code> with this email. GymDesk syncs won’t remove them; turn
        their access off here when they leave.
      </p>
      <div className="add-member-fields">
        <label className="field">
          <span>Email</span>
          <input type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="field">
          <span>Name</span>
          <input maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>Note (optional)</span>
          <input maxLength={60} placeholder="e.g. Remote trial" value={plan} onChange={(e) => setPlan(e.target.value)} />
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="btn-row">
        <button className="btn" type="submit" disabled={busy || !email.trim()}>
          {busy ? "Adding…" : "Add member"}
        </button>
        <button className="btn secondary" type="button" onClick={() => setOpen(false)}>
          Close
        </button>
      </div>
    </form>
  );
}

/** Admin only: a member account with a password, for trying the member app. */
function TestMember(props: { db: SupabaseClient; onDone: (note: string) => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("Test Member");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { data } = await props.db.auth.getSession();
      const res = await fetch("/api/admin/test-member", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
        body: JSON.stringify({ email, name, password }),
      });
      const out = (await res.json().catch(() => ({}))) as { status?: string; email?: string; error?: string };
      if (!res.ok) throw new Error(out.error ?? "Couldn’t make the test account.");
      setPassword("");
      await props.onDone(
        out.status === "updated"
          ? `New password set for the test account ${out.email}.`
          : `Test account ${out.email} is ready. Sign in at /app as a member with that password.`,
      );
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  };

  return (
    <form className="card" onSubmit={(e) => void submit(e)}>
      <h3>Test member account</h3>
      <p className="muted small">
        Makes a member account you can sign in to right away with a password: no email is sent and no GymDesk sync is
        needed. Use an address that isn’t a real member’s, such as a +test address of your own. Enter the same email again
        to set a new password.
      </p>
      <div className="add-member-fields">
        <label className="field">
          <span>Email</span>
          <input type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="field">
          <span>Name</span>
          <input maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>Password (8+ characters)</span>
          <input
            type={show ? "text" : "password"}
            required
            minLength={8}
            maxLength={72}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
        <span>Show password</span>
      </label>
      {error && <p className="error">{error}</p>}
      <button className="btn" type="submit" disabled={busy || !email.trim() || password.length < 8}>
        {busy ? "Saving…" : "Create or update test member"}
      </button>
    </form>
  );
}

function RosterUpload(props: { db: SupabaseClient; onSynced: (note: string) => Promise<void> }) {
  const [parsed, setParsed] = useState<(CsvRoster & { file: string }) | null>(null);
  const [full, setFull] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    setParsed(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setParsed({ ...rosterFromCsv(await file.text()), file: file.name });
    } catch (err) {
      setError(errorText(err));
    }
    e.target.value = "";
  };

  const sync = async () => {
    if (!parsed) return;
    setBusy(true);
    setError(null);
    try {
      const r = await syncRoster(props.db, GYM_ID, parsed.members, full);
      setParsed(null);
      await props.onSynced(
        `Synced ${r.received} members: ${r.active} active${r.removed ? `, ${r.removed} lost access` : ""}${r.restored ? `, ${r.restored} got access back` : ""}.`,
      );
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  };

  const active = parsed?.members.filter((m) => m.active).length ?? 0;
  return (
    <div className="card">
      <h3>Sync from GymDesk</h3>
      <p className="muted small">
        Export your members from GymDesk as a CSV and choose it here. It needs an email column; a status column (Active,
        Cancelled, Past due…) decides who has access.
      </p>
      <input type="file" accept=".csv,text/csv" onChange={(e) => void pick(e)} />
      {error && <p className="error">{error}</p>}
      {parsed && (
        <>
          <p>
            <strong>{parsed.file}</strong>: {parsed.members.length} members, {active} active
            {parsed.skipped ? `, ${parsed.skipped} rows skipped (no valid email)` : ""}.
          </p>
          <p className="muted small">
            Columns used: email “{parsed.columns.email}”, name “{parsed.columns.name ?? "none"}”, status “
            {parsed.columns.status ?? "none: everyone counts as active"}”, plan “{parsed.columns.plan ?? "none"}”, id “
            {parsed.columns.id ?? "none: email used"}”.
          </p>
          <label className="check">
            <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />
            <span>This is the full member list: anyone not in it loses app access</span>
          </label>
          <button className="btn" disabled={busy || parsed.members.length === 0} onClick={() => void sync()}>
            {busy ? "Syncing…" : `Sync ${parsed.members.length} members`}
          </button>
        </>
      )}
    </div>
  );
}

function WaiverAdmin(props: { db: SupabaseClient; current: WaiverRow | null; onPublished: () => Promise<void> }) {
  const { db, current } = props;
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const edit = () => {
    setTitle(current?.title ?? "KAOSMT remote training waiver");
    setBody(current?.body ?? "");
    setEditing(true);
  };

  const publish = async () => {
    const warning = current
      ? `Publish version ${current.version + 1}? Every member will have to read and accept it again before their next workout.`
      : "Publish the waiver? Members will have to accept it before their first workout.";
    if (!window.confirm(warning)) return;
    setBusy(true);
    setError(null);
    const { error } = await db.rpc("publish_waiver", { p_org: GYM_ID, p_title: title, p_body: body });
    setBusy(false);
    if (error) setError(errorText(error));
    else {
      setEditing(false);
      await props.onPublished();
    }
  };

  const exportCsv = async () => {
    const { data, error } = await db
      .from("waiver_acceptances")
      .select("waiver_version, typed_name, email, accepted_at, age_confirmed, device")
      .eq("organization_id", GYM_ID)
      .order("accepted_at");
    if (error) {
      setError(errorText(error));
      return;
    }
    const rows = (data ?? []) as {
      waiver_version: number;
      typed_name: string;
      email: string | null;
      accepted_at: string;
      age_confirmed: boolean;
      device: string | null;
    }[];
    const csv = toCsv([
      ["Waiver version", "Typed name", "Email", "Accepted at (UTC)", "Confirmed 18+", "Device"],
      ...rows.map((r) => [r.waiver_version, r.typed_name, r.email, r.accepted_at, r.age_confirmed ? "yes" : "no", r.device]),
    ]);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `kaosmt-waiver-acceptances-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="card waiver-editor">
      <h3>Waiver</h3>
      {current ? (
        <p className="muted small">
          Version {current.version}, published {new Date(current.published_at).toLocaleDateString(undefined, { dateStyle: "medium" })}.
          Published versions can’t be changed; publishing a new one asks every member to accept again.
        </p>
      ) : (
        <p className="pill warn">No waiver yet: members can sign in but can’t open any workout until you publish one.</p>
      )}
      {error && <p className="error">{error}</p>}
      {editing ? (
        <>
          <label className="field">
            <span>Title</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field">
            <span>Waiver text (from KAOSMT’s lawyer)</span>
            <textarea value={body} onChange={(e) => setBody(e.target.value)} />
          </label>
          <div className="btn-row">
            <button className="btn" disabled={busy || !title.trim() || body.trim().length < 20} onClick={() => void publish()}>
              {busy ? "Publishing…" : current ? `Publish version ${current.version + 1}` : "Publish"}
            </button>
            <button className="btn secondary" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <div className="btn-row">
          <button className="btn secondary" onClick={edit}>
            {current ? "Publish a new version" : "Write the waiver"}
          </button>
          <button className="btn secondary" disabled={!current} onClick={() => void exportCsv()}>
            Export acceptances (CSV)
          </button>
        </div>
      )}
    </div>
  );
}

type ActivityRow = {
  user_id: string;
  full_name: string | null;
  email: string | null;
  workout_name: string;
  finished_at: string;
  active_ms: number;
  completed: boolean;
  no_kettlebell: boolean;
};

function summarizeActivity(rows: ActivityRow[]): Record<string, { count: number; minutes: number; last: string }> {
  const out: Record<string, { count: number; minutes: number; last: string }> = {};
  for (const r of rows) {
    const o = (out[r.user_id] ??= { count: 0, minutes: 0, last: r.finished_at });
    o.count++;
    o.minutes += Math.round(r.active_ms / 60000);
    if (r.finished_at > o.last) o.last = r.finished_at;
  }
  return out;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
