"use client";

import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { GYM_ID, errorText, type Role } from "@/lib/db";
import { rosterFromCsv, syncRoster, toCsv, type CsvRoster, type MemberListRow, type WaiverRow } from "@/lib/members";

/** Coach page: members synced from GymDesk, their app access and the waiver. */
export function Members(props: { db: SupabaseClient; role: Role }) {
  const { db, role } = props;
  const [rows, setRows] = useState<MemberListRow[] | null>(null);
  const [waiver, setWaiver] = useState<WaiverRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const refresh = useCallback(async () => {
    const [m, w] = await Promise.all([
      db.rpc("member_list", { p_org: GYM_ID }),
      db.from("waivers").select("*").eq("organization_id", GYM_ID).order("version", { ascending: false }).limit(1).maybeSingle(),
    ]);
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

  const signedIn = rows?.filter((r) => r.user_id) ?? [];
  const waiting = rows?.filter((r) => !r.user_id && r.gymdesk_active) ?? [];
  const lastSync = rows?.reduce<string | null>((a, r) => (r.synced_at && (!a || r.synced_at > a) ? r.synced_at : a), null);
  const list = showAll ? (rows ?? []) : signedIn;

  return (
    <section>
      <div className="section-head">
        <h2>Members</h2>
      </div>
      <p className="muted">
        Members join and pay in GymDesk, then sign in to the member app at <code>/app</code> with the same email.
        {lastSync && <> Last GymDesk sync: {new Date(lastSync).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.</>}
      </p>
      {error && <p className="error">{error}</p>}
      {note && <p className="pill ok">{note}</p>}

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
                      {r.user_id && r.status === "active" && (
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

      <RosterUpload
        db={db}
        onSynced={async (text) => {
          setNote(text);
          await refresh();
        }}
      />
      {role === "admin" && <WaiverAdmin db={db} current={waiver} onPublished={refresh} />}
    </section>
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
      .select("waiver_version, typed_name, email, accepted_at, device")
      .eq("organization_id", GYM_ID)
      .order("accepted_at");
    if (error) {
      setError(errorText(error));
      return;
    }
    const rows = (data ?? []) as { waiver_version: number; typed_name: string; email: string | null; accepted_at: string; device: string | null }[];
    const csv = toCsv([
      ["Waiver version", "Typed name", "Email", "Accepted at (UTC)", "Device"],
      ...rows.map((r) => [r.waiver_version, r.typed_name, r.email, r.accepted_at, r.device]),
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
