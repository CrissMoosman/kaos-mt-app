import { createHash, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { GYM_ID } from "../../../lib/gym";

/**
 * POST /api/tv-login — signs a member's own smart TV in with a code.
 *
 *   { "action": "start" }               → { code, pollToken, expiresAt }
 *   { "action": "poll", "pollToken" }   → { status: "waiting" | "expired" }
 *                                       or { status: "approved", tokenHash }
 *
 * The TV keeps pollToken to itself; the database only stores its hash. Once
 * the member approves the code on their phone, the next poll returns a
 * one-time sign-in token for that member, which the TV exchanges with
 * Supabase (verifyOtp). Needs SUPABASE_SERVICE_ROLE_KEY on the server.
 */

export const dynamic = "force-dynamic";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;
}

export async function POST(req: Request) {
  const db = admin();
  if (!db) return Response.json({ error: "Server not configured" }, { status: 500 });
  let body: { action?: unknown; pollToken?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Expected JSON" }, { status: 400 });
  }

  if (body.action === "start") {
    const pollToken = randomBytes(32).toString("hex");
    const { data, error } = await db.rpc("tv_login_start", { p_org: GYM_ID, p_poll_hash: hash(pollToken) });
    if (error) return Response.json({ error: error.message }, { status: error.code === "53400" ? 429 : 500 });
    return Response.json({ ...(data as { code: string; expiresAt: string }), pollToken });
  }

  if (body.action === "poll") {
    if (typeof body.pollToken !== "string" || !/^[0-9a-f]{64}$/.test(body.pollToken)) {
      return Response.json({ error: "Bad poll token" }, { status: 400 });
    }
    const { data, error } = await db.rpc("tv_login_claim", { p_poll_hash: hash(body.pollToken) });
    if (error) return Response.json({ error: error.message }, { status: 500 });
    const claim = data as { status: "waiting" | "expired" | "approved"; email?: string | null };
    if (claim.status !== "approved") return Response.json({ status: claim.status });
    if (!claim.email) return Response.json({ status: "expired" });
    // A one-time sign-in for that member. Nothing is emailed.
    const link = await db.auth.admin.generateLink({ type: "magiclink", email: claim.email });
    if (link.error || !link.data.properties?.hashed_token) {
      return Response.json({ error: link.error?.message ?? "Couldn’t sign the TV in" }, { status: 500 });
    }
    return Response.json({ status: "approved", tokenHash: link.data.properties.hashed_token });
  }

  return Response.json({ error: "Unknown action" }, { status: 400 });
}
