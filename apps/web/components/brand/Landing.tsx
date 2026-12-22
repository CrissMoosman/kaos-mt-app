"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Logo } from "./Logo";
import { SignInForm } from "./SignInForm";
import { hasSupabase, supabase } from "@/lib/supabase";
import { homeFor, type Audience } from "@/lib/nav";
import { loadViewer } from "@/lib/viewer";

/**
 * The front door, at / and /login: the logo and sign-in, with a switch for
 * members and for coaches and admins. Someone already signed in goes straight
 * to their dashboard (or to `?next=`, when a page sent them here).
 *
 * Links in confirmation and password-reset emails come back here too.
 */
export function Landing() {
  const [ready, setReady] = useState(false);
  const [audience, setAudience] = useState<Audience>("member");
  const [next, setNext] = useState<string | undefined>(undefined);
  const [deleted, setDeleted] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [linkError, setLinkError] = useState<string | undefined>(undefined);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    // Read this before the Supabase client starts: it signs in from the link and clears it.
    const link = new URLSearchParams(window.location.hash.slice(1));
    const isRecovery = link.get("type") === "recovery";
    if (link.has("error")) {
      setLinkError("That email link has expired or was already used. Sign in, or choose “Forgot password?” for a new one.");
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    const n = safeNext(q.get("next"));
    setNext(n);
    setDeleted(q.has("deleted"));
    if (q.get("as") === "coach" || (n && !n.startsWith("/app"))) setAudience("staff");
    if (!hasSupabase()) {
      setReady(true);
      return;
    }
    void loadViewer()
      .then(async (v) => {
        if (v && isRecovery) {
          setRecovering(true);
          setReady(true);
        } else if (v) {
          // The new gym's owner has no role until they press "Set up" on the coach page.
          const owner = !v.role && !n && (((await supabase().rpc("bootstrap_gyms")).data ?? []) as unknown[]).length > 0;
          window.location.replace(n ?? (owner ? "/coach" : homeFor(v.role)));
        } else setReady(true);
      })
      .catch(() => setReady(true));
  }, []);

  return (
    <main className="landing">
      <div className="landing-hero">
        <Logo size={168} className="landing-logo" />
        <h1 className="landing-title">
          KAOS <span>Training</span>
        </h1>
        <p className="muted">KaosMT dynamic remote workout application, choose from workouts in the library or sign up for custom programming</p>
      </div>

      <div className="landing-card">
        {deleted && <p className="pill ok">Your account and history were deleted.</p>}
        {!hasSupabase() ? (
          <p className="muted">The database isn’t set up in this copy of the app yet.</p>
        ) : ready ? (
          <>
            <SignInForm
              audience={audience}
              onAudience={(a) => {
                setAudience(a);
                // A page that asked for sign-in wins; otherwise the switch decides.
                if (next && (a === "member") !== next.startsWith("/app")) setNext(undefined);
              }}
              next={next}
              recovering={recovering}
              initialError={linkError}
            />
          </>
        ) : (
          <p className="muted">Loading…</p>
        )}
      </div>

      <footer className="landing-foot muted small">
        Setting up a screen? <Link href="/tv">Gym TV</Link> · <Link href="/tv/home">Your own TV at home</Link>
      </footer>
    </main>
  );
}

/** Only paths on this site, never `//elsewhere`. */
function safeNext(next: string | null): string | undefined {
  return next && /^\/[a-z]/i.test(next) && !next.startsWith("//") ? next : undefined;
}
