"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { errorText } from "@/lib/db";
import type { Audience } from "@/lib/nav";

/**
 * Email link (and Google/Apple once they're set up) sign-in, with a switch for
 * who is signing in. The switch only decides where the link leads and the
 * wording; what someone can do comes from their role in the database.
 */
export function SignInForm(props: { audience: Audience; onAudience: (a: Audience) => void; next?: string }) {
  const { audience } = props;
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mailbox, setMailbox] = useState<string | null>(null);

  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
    if (/127\.0\.0\.1|localhost/.test(url)) setMailbox(`http://${window.location.hostname}:54324`);
  }, []);

  const redirect = () => `${window.location.origin}${props.next ?? (audience === "member" ? "/app" : "/coach")}`;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await supabase().auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: redirect() } });
    setBusy(false);
    if (error) setError(errorText(error));
    else setSent(true);
  };

  const withProvider = async (provider: Provider) => {
    setBusy(true);
    setError(null);
    const { error } = await supabase().auth.signInWithOAuth({ provider, options: { redirectTo: redirect() } });
    // On success the browser is already leaving for Google or Apple.
    if (error) {
      setBusy(false);
      setError(errorText(error));
    }
  };

  if (sent) {
    return (
      <div className="signin">
        <p>
          We sent a sign-in link to <strong>{email}</strong>. Open it on this device.
        </p>
        {mailbox && (
          <p className="muted small">
            Local development: emails aren’t really sent. Open them at <a href={mailbox}>{mailbox}</a>.
          </p>
        )}
        <button className="btn secondary" onClick={() => setSent(false)}>
          Use a different email
        </button>
      </div>
    );
  }

  return (
    <form className="signin" onSubmit={submit}>
      <div className="who" role="radiogroup" aria-label="I am a">
        {(
          [
            ["member", "Member", "Train at home"],
            ["staff", "Coach / Admin", "Run classes and the gym"],
          ] as const
        ).map(([key, label, sub]) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={audience === key}
            className={audience === key ? "who-opt on" : "who-opt"}
            onClick={() => props.onAudience(key)}
          >
            <strong>{label}</strong>
            <span className="muted small">{sub}</span>
          </button>
        ))}
      </div>

      <p className="muted small">
        {audience === "member"
          ? "Use the same email as your KAOS membership in GymDesk."
          : "Use your coach email. New coaches are added by a KAOS admin."}
      </p>
      <label className="field">
        <span>Email</span>
        <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      {error && <p className="error">{error}</p>}
      <button className="btn wide" disabled={busy || !email.trim()}>
        {busy ? "Sending…" : "Email me a sign-in link"}
      </button>
      {providers.length > 0 && (
        <div className="oauth">
          <p className="muted small or">or</p>
          {providers.map((p) => (
            <button key={p} type="button" className={`btn secondary wide oauth-${p}`} disabled={busy} onClick={() => void withProvider(p)}>
              Continue with {p === "google" ? "Google" : "Apple"}
            </button>
          ))}
          {audience === "member" && (
            <p className="muted small">Your Google or Apple email must be the one GymDesk has. With Apple, choose “Share My Email”.</p>
          )}
        </div>
      )}
    </form>
  );
}

type Provider = "google" | "apple";

/** Google and Apple buttons show only once they're set up in Supabase: NEXT_PUBLIC_AUTH_PROVIDERS=google,apple */
const providers: Provider[] = (process.env.NEXT_PUBLIC_AUTH_PROVIDERS ?? "")
  .split(",")
  .map((p) => p.trim().toLowerCase())
  .filter((p): p is Provider => p === "google" || p === "apple");
