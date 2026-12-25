import type { SupabaseClient } from "@supabase/supabase-js";
import type { VersionRow } from "./db";

/** One member in a GymDesk list, as `apply_gymdesk_roster` takes it. */
export type RosterMember = { id: string; email: string; name?: string; plan?: string; active: boolean };

export type MemberAccess = "staff" | "member" | "paused" | "removed" | "not_found";

export type MemberAppStatus = {
  access: MemberAccess;
  name: string | null;
  waiver: { id: string; version: number; title: string } | null;
  waiverAccepted: boolean;
};

export type WaiverRow = { id: string; organization_id: string; version: number; title: string; body: string; published_at: string };

export type MemberListRow = {
  user_id: string | null;
  gymdesk_member_id: string | null;
  email: string | null;
  full_name: string | null;
  plan: string | null;
  gymdesk_active: boolean | null;
  status: "active" | "paused" | "removed" | "not signed in";
  waiver_version: number | null;
  waiver_accepted_at: string | null;
  synced_at: string | null;
  /** Where the roster entry came from; null when not on the roster. */
  source: "gymdesk" | "manual" | null;
};

export type SyncResult = { received: number; active: number; removed: number; restored: number };

export async function memberAppStatus(db: SupabaseClient, org: string): Promise<MemberAppStatus> {
  const { data, error } = await db.rpc("member_app_status", { p_org: org });
  if (error) throw error;
  return data as MemberAppStatus;
}

export async function homeLibrary(db: SupabaseClient, org: string): Promise<VersionRow[]> {
  const { data, error } = await db.rpc("home_library", { p_org: org });
  if (error) throw error;
  return (data ?? []) as VersionRow[];
}

export async function syncRoster(db: SupabaseClient, org: string, members: RosterMember[], full: boolean): Promise<SyncResult> {
  const { data, error } = await db.rpc("apply_gymdesk_roster", { p_org: org, p_members: members, p_full: full });
  if (error) throw error;
  return data as SyncResult;
}

export type AddMemberResult = { status: "added" | "updated" | "already_in_gymdesk" };

/** Adds someone by hand, so they can sign in at /app with that email. */
export async function addManualMember(
  db: SupabaseClient,
  org: string,
  m: { email: string; name?: string; plan?: string },
): Promise<AddMemberResult> {
  const { data, error } = await db.rpc("add_manual_member", {
    p_org: org,
    p_email: m.email,
    p_name: m.name ?? null,
    p_plan: m.plan ?? null,
  });
  if (error) throw error;
  return data as AddMemberResult;
}

/** Turns a hand-added member's access off or back on. */
export async function setManualMemberActive(db: SupabaseClient, org: string, email: string, active: boolean): Promise<void> {
  const { error } = await db.rpc("set_manual_member_active", { p_org: org, p_email: email, p_active: active });
  if (error) throw error;
}

export function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/** The waiver this device is on, for the acceptance record. */
export function deviceLabel(): string {
  if (typeof navigator === "undefined") return "unknown";
  return navigator.userAgent.slice(0, 300);
}

// ---------------------------------------------------------------------------
// GymDesk CSV export → roster
// ---------------------------------------------------------------------------

/** Splits CSV text into rows, handling quoted fields, doubled quotes and CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows;
}

const INACTIVE = /inactive|cancel|frozen|freeze|suspend|past\s*due|unpaid|overdue|expired|terminat|on\s*hold|declined|failed|lapsed/i;
const ACTIVE = /^(active|current|paid|good standing|ok|yes|true|1)$/i;

/** Whether a GymDesk status value means "active and paid". */
export function statusIsActive(value: string): boolean {
  const v = value.trim();
  if (!v || INACTIVE.test(v)) return false;
  return ACTIVE.test(v) || /\bactive\b/i.test(v);
}

export type CsvRoster = { members: RosterMember[]; skipped: number; columns: Record<string, string | null> };

/**
 * Reads a member export. Column names vary, so they're matched loosely:
 * an id, an email, a name (or first and last name), a status and a plan.
 * Without a status column, everyone in the file counts as active.
 */
export function rosterFromCsv(text: string): CsvRoster {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error("That file has no member rows.");
  const head = rows[0]!;
  const header = head.map((h) => h.trim().toLowerCase());
  const find = (...tests: RegExp[]) => {
    for (const t of tests) {
      const i = header.findIndex((h) => t.test(h));
      if (i >= 0) return i;
    }
    return -1;
  };
  const col = {
    id: find(/^(member\s*)?id$/, /member\s*(id|number|#)/, /^(customer|client|contact)\s*id$/, /\bid$/),
    email: find(/^e-?mail( address)?$/, /e-?mail/),
    name: find(/^(full\s*)?name$/, /^member( name)?$/),
    first: find(/^first(\s*name)?$/),
    last: find(/^last(\s*name)?$/, /^surname$/),
    status: find(/^(membership\s*)?status$/, /billing\s*status/, /status/, /^active$/),
    plan: find(/^(membership\s*)?plan$/, /^membership( name| type)?$/, /plan/, /membership/),
  };
  if (col.email < 0) throw new Error("Couldn’t find an email column in that file.");

  const members: RosterMember[] = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const get = (i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");
    const email = get(col.email).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      skipped++;
      continue;
    }
    const name = get(col.name) || [get(col.first), get(col.last)].filter(Boolean).join(" ");
    members.push({
      // Without an id column, the email is the member's id.
      id: get(col.id) || email,
      email,
      name: name || undefined,
      plan: get(col.plan) || undefined,
      active: col.status < 0 ? true : statusIsActive(get(col.status)),
    });
  }
  const label = (i: number) => (i >= 0 ? (head[i] ?? "").trim() || null : null);
  return {
    members,
    skipped,
    columns: {
      id: label(col.id),
      email: label(col.email),
      name: col.name >= 0 ? label(col.name) : [label(col.first), label(col.last)].filter(Boolean).join(" + ") || null,
      status: label(col.status),
      plan: label(col.plan),
    },
  };
}

/** Turns rows into CSV text, for the waiver export. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows
    .map((r) =>
      r
        .map((v) => {
          const s = v == null ? "" : String(v);
          // Quote, and stop spreadsheet formula injection.
          const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
          return /[",\n\r]/.test(safe) || safe !== s ? `"${safe.replace(/"/g, '""')}"` : safe;
        })
        .join(","),
    )
    .join("\r\n");
}
