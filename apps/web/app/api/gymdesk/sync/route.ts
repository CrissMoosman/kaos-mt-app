import { timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { GYM_ID } from "../../../../lib/gym";
import { statusIsActive, type RosterMember } from "../../../../lib/members";

/**
 * POST /api/gymdesk/sync — GymDesk's member list, pushed in.
 *
 * Send `Authorization: Bearer <GYMDESK_SYNC_SECRET>` and either
 *   { "members": [ {id, email, name?, plan?, active | status} ], "full": true }
 * for the whole list (anyone left out loses access), or one member at a time,
 *   { "member": {id, email, name?, plan?, active | status} }
 * for a change event (only that member is updated). `status` is GymDesk's
 * own wording ("Active", "Cancelled", "Past due"...).
 *
 * Needs SUPABASE_SERVICE_ROLE_KEY and GYMDESK_SYNC_SECRET on the server only.
 */

export const dynamic = "force-dynamic";

type Incoming = { id?: unknown; email?: unknown; name?: unknown; plan?: unknown; active?: unknown; status?: unknown };

function authorized(req: Request): boolean {
  const secret = process.env.GYMDESK_SYNC_SECRET ?? "";
  if (secret.length < 24) return false;
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

function normalize(m: Incoming): RosterMember | null {
  const email = typeof m.email === "string" ? m.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  const id = typeof m.id === "string" || typeof m.id === "number" ? String(m.id).trim() : "";
  const active =
    typeof m.active === "boolean" ? m.active : typeof m.status === "string" ? statusIsActive(m.status) : false;
  return {
    id: id || email,
    email,
    name: typeof m.name === "string" ? m.name.trim() || undefined : undefined,
    plan: typeof m.plan === "string" ? m.plan.trim() || undefined : undefined,
    active,
  };
}

export async function POST(req: Request) {
  if (!authorized(req)) return Response.json({ error: "Not authorized" }, { status: 401 });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return Response.json({ error: "Server not configured" }, { status: 500 });

  let body: { members?: Incoming[]; member?: Incoming; full?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Expected JSON" }, { status: 400 });
  }

  const list = Array.isArray(body.members) ? body.members : body.member ? [body.member] : null;
  if (!list) return Response.json({ error: "Send members or member" }, { status: 400 });
  if (list.length > 20_000) return Response.json({ error: "Too many members in one request" }, { status: 413 });
  const members = list.map(normalize).filter((m): m is RosterMember => m !== null);
  // A whole list replaces the roster; a single event never removes anyone else.
  const full = Array.isArray(body.members) && body.full !== false;
  if (full && members.length === 0) return Response.json({ error: "Refusing to sync an empty list" }, { status: 400 });

  const db = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await db.rpc("apply_gymdesk_roster", { p_org: GYM_ID, p_members: members, p_full: full });
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ ...data, skipped: list.length - members.length, full });
}
