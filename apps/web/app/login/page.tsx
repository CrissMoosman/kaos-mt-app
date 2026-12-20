"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { hasSupabase, supabase } from "@/lib/supabase";
import { errorText } from "@/lib/db";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mailbox, setMailbox] = useState<string | null>(null);
  const [forMembers, setForMembers] = useState(false);

  useEffect(() => {
    if (!hasSupabase()) return;
    // Already signed in (for example, back from the email link): go straight on.
    void supabase()
      .auth.getSession()
      .then(({ data }) => {
        if (data.session && !data.session.user.is_anonymous) window.location.replace(afterSignIn());
      });
    setForMembers(afterSignIn().startsWith("/app"));
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
    if (/127\.0\.0\.1|localhost/.test(url)) setMailbox(`http://${window.location.hostname}:54324`);
  }, []);

  if (!hasSupabase()) {
    return (
      <main className="page narrow">
        <p className="brand">KAOSMT</p>
        <h1>Sign in</h1>
        <p className="muted">The database isn’t set up in this copy of the app yet.</p>
      </main>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await supabase().auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: `${window.location.origin}${afterSignIn()}` },
    });
    setBusy(false);
    if (error) setError(errorText(error));
    else setSent(true);
  };

  return (
    <main className="page narrow">
      <p className="brand">
        <Link href="/">KAOSMT</Link>
      </p>
      <h1>{forMembers ? "Member sign-in" : "Coach sign-in"}</h1>
      {forMembers && !sent && <p className="muted">Use the same email as your KAOSMT membership in GymDesk.</p>}
      {sent ? (
        <>
          <p>
            We sent a sign-in link to <strong>{email}</strong>. Open it on this device.
          </p>
          {mailbox && (
            <p className="muted">
              Local development: emails aren’t really sent. Open them at <a href={mailbox}>{mailbox}</a>.
            </p>
          )}
          <button className="btn secondary" onClick={() => setSent(false)}>
            Use a different email
          </button>
        </>
      ) : (
        <form onSubmit={submit}>
          <label className="field">
            <span>Email</span>
            <input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          {error && <p className="error">{error}</p>}
          <button className="btn" disabled={busy || !email.trim()}>
            {busy ? "Sending…" : "Email me a sign-in link"}
          </button>
        </form>
      )}
    </main>
  );
}

/** Where the sign-in link leads: `?next=/remote` from the remote, else the coach page. */
function afterSignIn(): string {
  const next = new URLSearchParams(window.location.search).get("next") ?? "";
  return /^\/[a-z]/i.test(next) && !next.startsWith("//") ? next : "/coach";
}
