"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { errorText } from "@/lib/db";
import { homeFor, type Audience } from "@/lib/nav";
import { loadViewer } from "@/lib/viewer";

/**
 * Email and password sign-in, with a switch for who is signing in.
 *
 * Email is only sent to confirm a new account and to reset a password, so
 * signing in doesn't use up the email allowance. Those emails work two ways:
 * Supabase's standard ones hold a link (it comes back to the landing page,
 * which finishes the job), and our own templates also show a code to type
 * here. Changing the templates can need custom SMTP, so both must work.
 *
 * The switch only decides the wording and where to go next; what someone can
 * do comes from their role in the database.
 */

type Step =
  | { kind: "sign-in" }
  | { kind: "sign-up" }
  | { kind: "confirm"; email: string; password: string } // code from the "confirm your account" email
  | { kind: "forgot" }
  | { kind: "reset"; email: string } // code from the "reset password" email
  | { kind: "new-password" }; // back from the link in that email, already signed in

const MIN_PASSWORD = 8;

export function SignInForm(props: {
  audience: Audience;
  onAudience: (a: Audience) => void;
  next?: string;
  /** They came back from a password-reset link: ask for the new password. */
  recovering?: boolean;
  /** Something to say up front, such as an expired link. */
  initialError?: string;
}) {
  const { audience } = props;
  const [step, setStep] = useState<Step>({ kind: props.recovering ? "new-password" : "sign-in" });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(props.initialError ?? null);
  const [note, setNote] = useState<string | null>(null);
  const [mailbox, setMailbox] = useState<string | null>(null);

  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
    if (/127\.0\.0\.1|localhost/.test(url)) setMailbox(`http://${window.location.hostname}:54324`);
  }, []);

  const go = (s: Step) => {
    setStep(s);
    setError(null);
    setNote(null);
    setCode("");
    if (s.kind !== "confirm") setPassword("");
  };

  /** Signed in: on to the page that asked, else this person's dashboard. */
  const done = async () => {
    if (props.next) return window.location.replace(props.next);
    if (audience === "staff") return window.location.replace("/coach");
    const v = await loadViewer().catch(() => null);
    window.location.replace(homeFor(v?.role));
  };

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await f();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const db = () => supabase();
  const cleanEmail = email.trim().toLowerCase();
  /** Where an emailed link comes back to: this page, which then sends them on. */
  const linkBack = () => `${window.location.origin}/login?next=${encodeURIComponent(props.next ?? (audience === "staff" ? "/coach" : "/app"))}`;

  const signIn = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { error } = await db().auth.signInWithPassword({ email: cleanEmail, password });
      if (error?.code === "email_not_confirmed") {
        // They signed up but never typed the code. Send a fresh one.
        const r = await db().auth.resend({ type: "signup", email: cleanEmail, options: { emailRedirectTo: linkBack() } });
        setStep({ kind: "confirm", email: cleanEmail, password });
        if (r.error) throw r.error;
        setNote("This account isn’t confirmed yet. We’ve sent you a new email.");
        return;
      }
      if (error?.code === "invalid_credentials") {
        throw new Error("That email and password don’t match. If you used to sign in with an email link, choose “Forgot password?” to set one.");
      }
      if (error) throw error;
      await done();
    });
  };

  const signUp = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (password.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters for your password.`);
      const { data, error } = await db().auth.signUp({ email: cleanEmail, password, options: { emailRedirectTo: linkBack() } });
      if (error && error.code !== "user_already_exists") throw error;
      if (data.session) return done(); // email confirmation is off
      // An address that already has an account: an error, or (to hide who has an
      // account) a user with no identities and no email sent.
      if (error || (data.user && (data.user.identities?.length ?? 0) === 0)) {
        go({ kind: "sign-in" });
        setError("There’s already an account for this email. Sign in, or choose “Forgot password?”.");
        return;
      }
      setStep({ kind: "confirm", email: cleanEmail, password });
    });
  };

  const confirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (step.kind !== "confirm") return;
    void run(async () => {
      const { error } = await db().auth.verifyOtp({ email: step.email, token: code, type: "signup" });
      if (error) throw codeError(error);
      await done();
    });
  };

  const sendReset = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { error } = await db().auth.resetPasswordForEmail(cleanEmail, { redirectTo: linkBack() });
      if (error) throw error;
      setStep({ kind: "reset", email: cleanEmail });
    });
  };

  const reset = (e: React.FormEvent) => {
    e.preventDefault();
    if (step.kind !== "reset") return;
    void run(async () => {
      if (password.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters for your password.`);
      const v = await db().auth.verifyOtp({ email: step.email, token: code, type: "recovery" });
      if (v.error) throw codeError(v.error);
      const u = await db().auth.updateUser({ password });
      if (u.error) throw u.error;
      await done();
    });
  };

  const saveNewPassword = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { error } = await db().auth.updateUser({ password });
      if (error) throw error;
      await done();
    });
  };

  const resend = (type: "signup" | "recovery", to: string) =>
    void run(async () => {
      const { error } = type === "signup"
          ? await db().auth.resend({ type, email: to, options: { emailRedirectTo: linkBack() } })
          : await db().auth.resetPasswordForEmail(to, { redirectTo: linkBack() });
      if (error) throw error;
      setNote("We sent a new email. Only the newest one works.");
    });

  const who = (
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
  );

  const emailField = (
    <label className="field">
      <span>Email</span>
      <input key="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
    </label>
  );

  const passwordField = (label: string, isNew: boolean) => (
    <label className="field">
      <span className="field-row">
        {label}
        <button type="button" className="link-btn small" onClick={() => setShowPassword((s) => !s)}>
          {showPassword ? "Hide" : "Show"}
        </button>
      </span>
      <input
        type={showPassword ? "text" : "password"}
        required
        minLength={isNew ? MIN_PASSWORD : undefined}
        autoComplete={isNew ? "new-password" : "current-password"}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      {isNew && <span className="muted small">At least {MIN_PASSWORD} characters.</span>}
    </label>
  );

  const codeField = (
    <label className="field">
      <span>Code from the email</span>
      <input
        key="code"
        className="code-input"
        required
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6,10}"
        maxLength={10}
        autoFocus
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
      />
    </label>
  );

  const messages = (
    <>
      {note && <p className="ok small">{note}</p>}
      {error && <p className="error">{error}</p>}
      {mailbox && step.kind !== "sign-in" && step.kind !== "sign-up" && (
        <p className="muted small">
          Local development: emails aren’t really sent. Read them at <a href={mailbox}>{mailbox}</a>.
        </p>
      )}
    </>
  );

  if (step.kind === "new-password") {
    return (
      <form className="signin" onSubmit={saveNewPassword}>
        <h2>Choose a new password</h2>
        {passwordField("New password", true)}
        {messages}
        <button className="btn wide" disabled={busy || password.length < MIN_PASSWORD}>
          {busy ? "Saving…" : "Save password and continue"}
        </button>
      </form>
    );
  }

  if (step.kind === "confirm" || step.kind === "reset") {
    const isReset = step.kind === "reset";
    return (
      <form className="signin" onSubmit={isReset ? reset : confirm}>
        <h2>Check your email</h2>
        <p className="muted small">
          We emailed <strong>{step.email}</strong>. Open the link in it to {isReset ? "choose a new password" : "finish creating your account"}.
          It can take a minute to arrive; check spam too.
        </p>
        <p className="muted small">If the email shows a code instead, type it here{isReset ? " with your new password" : ""}.
        </p>
        {codeField}
        {isReset && passwordField("New password", true)}
        {messages}
        <button className="btn wide" disabled={busy || code.length < 6 || (isReset && password.length < MIN_PASSWORD)}>
          {busy ? "Checking…" : isReset ? "Save password and sign in" : "Confirm and sign in"}
        </button>
        <p className="signin-links small">
          <button type="button" className="link-btn" disabled={busy} onClick={() => resend(isReset ? "recovery" : "signup", step.email)}>
            Send a new email
          </button>
          <button type="button" className="link-btn" onClick={() => go({ kind: "sign-in" })}>
            Back to sign in
          </button>
        </p>
      </form>
    );
  }

  if (step.kind === "forgot") {
    return (
      <form className="signin" onSubmit={sendReset}>
        <h2>Reset your password</h2>
        <p className="muted small">We’ll email you a way to set a new password. This also works if you’ve never set one.</p>
        {emailField}
        {messages}
        <button className="btn wide" disabled={busy || !cleanEmail}>
          {busy ? "Sending…" : "Email me"}
        </button>
        <p className="signin-links small">
          <button type="button" className="link-btn" onClick={() => go({ kind: "sign-in" })}>
            Back to sign in
          </button>
        </p>
      </form>
    );
  }

  const signingUp = step.kind === "sign-up";
  return (
    <form className="signin" onSubmit={signingUp ? signUp : signIn}>
      <h2>{signingUp ? "Create your account" : "Sign in"}</h2>
      {who}
      <p className="muted small">
        {audience === "member"
          ? "Use the same email as your KAOS membership in GymDesk."
          : "Use your coach email. New coaches are added by a KAOS admin."}
      </p>
      {emailField}
      {passwordField("Password", signingUp)}
      {messages}
      <button className="btn wide" disabled={busy || !cleanEmail || !password}>
        {busy ? (signingUp ? "Creating…" : "Signing in…") : signingUp ? "Create account" : "Sign in"}
      </button>
      <p className="signin-links small">
        {signingUp ? (
          <button type="button" className="link-btn" onClick={() => go({ kind: "sign-in" })}>
            Already have an account? Sign in
          </button>
        ) : (
          <>
            <button type="button" className="link-btn" onClick={() => go({ kind: "sign-up" })}>
              First time here? Create an account
            </button>
            <button type="button" className="link-btn" onClick={() => go({ kind: "forgot" })}>
              Forgot password?
            </button>
          </>
        )}
      </p>
      {providers.length > 0 && (
        <div className="oauth">
          <p className="muted small or">or</p>
          {providers.map((p) => (
            <button
              key={p}
              type="button"
              className={`btn secondary wide oauth-${p}`}
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const next = props.next ?? (audience === "member" ? "/app" : "/coach");
                  const { error } = await db().auth.signInWithOAuth({ provider: p, options: { redirectTo: `${window.location.origin}${next}` } });
                  if (error) throw error;
                })
              }
            >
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

/** Supabase says "Token has expired or is invalid" for both a wrong and an old code. */
function codeError(e: { code?: string; message: string }): Error {
  if (e.code === "otp_expired" || /expired|invalid/i.test(e.message)) {
    return new Error("That code didn’t work. Check it against the newest email, or send a new email.");
  }
  return new Error(errorText(e));
}

type Provider = "google" | "apple";

/** Google and Apple buttons show only once they're set up in Supabase: NEXT_PUBLIC_AUTH_PROVIDERS=google,apple */
const providers: Provider[] = (process.env.NEXT_PUBLIC_AUTH_PROVIDERS ?? "")
  .split(",")
  .map((p) => p.trim().toLowerCase())
  .filter((p): p is Provider => p === "google" || p === "apple");
