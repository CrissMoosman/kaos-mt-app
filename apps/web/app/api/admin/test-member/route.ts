import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { GYM_ID } from "../../../../lib/gym";

/**
 * POST /api/admin/test-member — an admin makes a member account for testing.
 *
 * Send `Authorization: Bearer <the admin's access token>` and
 *   { "email": "...", "password": "...", "name"?: "..." }
 *
 * Creates a confirmed account (no email is sent) that is a member of the gym
 * and on the roster as "Test account", so it signs in at /app straight away
 * with that password. Run it again for the same email to set a new password;
 * that only works on accounts this endpoint made, never on real members.
 * The member still accepts the waiver on first sign-in, like anyone else.
 *
 * Needs SUPABASE_SERVICE_ROLE_KEY on the server.
 */

export const dynamic = "force-dynamic";

const MIN_PASSWORD = 8;
const TEST_FLAG = "kaos_test_account";

function admin(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
}

const fail = (error: string, status: number) => Response.json({ error }, { status });

export async function POST(req: Request) {
  const db = admin();
  if (!db) return fail("Server not configured", 500);

  // Only the gym's admins.
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return fail("Sign in as an admin first", 401);
  const caller = await db.auth.getUser(token);
  if (caller.error || !caller.data.user) return fail("Sign in as an admin first", 401);
  const role = await db
    .from("organization_members")
    .select("role, status")
    .eq("organization_id", GYM_ID)
    .eq("user_id", caller.data.user.id)
    .maybeSingle();
  if (role.data?.role !== "admin" || role.data.status !== "active") return fail("Only admins can make test accounts", 403);

  let body: { email?: unknown; password?: unknown; name?: unknown };
  try {
    body = await req.json();
  } catch {
    return fail("Expected JSON", 400);
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 100) : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return fail("Enter a valid email address", 400);
  if (password.length < MIN_PASSWORD || password.length > 72) {
    return fail(`Use ${MIN_PASSWORD} to 72 characters for the password`, 400);
  }

  // Make the account, or reset the password of one this endpoint made before.
  let userId: string;
  let status: "created" | "updated";
  const made = await db.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: { [TEST_FLAG]: true },
    user_metadata: name ? { full_name: name } : {},
  });
  if (made.data.user) {
    userId = made.data.user.id;
    status = "created";
  } else {
    const existing = await db.from("profiles").select("id").eq("email", email).maybeSingle();
    const found = existing.data ? await db.auth.admin.getUserById(existing.data.id as string) : null;
    const user = found?.data.user;
    if (!user) return fail(made.error?.message ?? "Couldn’t make that account", 500);
    if (user.app_metadata?.[TEST_FLAG] !== true) {
      return fail("That email already has a real account. Use a different email for the test member.", 409);
    }
    const reset = await db.auth.admin.updateUserById(user.id, { password, email_confirm: true });
    if (reset.error) return fail(reset.error.message, 500);
    userId = user.id;
    status = "updated";
  }

  // On the roster and a member of the gym, so it gets in without a GymDesk sync.
  const gymdeskId = `manual:${email}`;
  const roster = await db.from("gymdesk_roster").upsert(
    {
      organization_id: GYM_ID,
      gymdesk_member_id: gymdeskId,
      email,
      full_name: name || null,
      plan: "Test account",
      active: true,
      source: "manual",
      synced_at: new Date().toISOString(),
    },
    { onConflict: "organization_id,gymdesk_member_id" },
  );
  if (roster.error) return fail(roster.error.message, 500);
  const member = await db
    .from("organization_members")
    .upsert(
      { organization_id: GYM_ID, user_id: userId, role: "member", status: "active", gymdesk_member_id: gymdeskId },
      { onConflict: "organization_id,user_id" },
    );
  if (member.error) return fail(member.error.message, 500);
  if (name) await db.from("profiles").update({ full_name: name }).eq("id", userId);

  return Response.json({ status, email });
}
