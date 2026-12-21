"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Logo } from "./Logo";
import { SignInForm } from "./SignInForm";
import { hasSupabase } from "@/lib/supabase";
import { homeFor, type Audience } from "@/lib/nav";
import { loadViewer } from "@/lib/viewer";

/**
 * The front door, at / and /login: the logo and sign-in, with a switch for
 * members and for coaches and admins. Someone already signed in goes straight
 * to their dashboard (or to `?next=`, when a page sent them here).
 */
export function Landing() {
  const [ready, setReady] = useState(false);
  const [audience, setAudience] = useState<Audience>("member");
  const [next, setNext] = useState<string | undefined>(undefined);
  const [deleted, setDeleted] = useState(false);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const n = safeNext(q.get("next"));
    setNext(n);
    setDeleted(q.has("deleted"));
    if (q.get("as") === "coach" || (n && !n.startsWith("/app"))) setAudience("staff");
    if (!hasSupabase()) {
      setReady(true);
      return;
    }
    void loadViewer()
      .then((v) => {
        if (v) window.location.replace(n ?? homeFor(v.role));
        else setReady(true);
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
            <h2>Sign in</h2>
            <SignInForm
              audience={audience}
              onAudience={(a) => {
                setAudience(a);
                // A page that asked for sign-in wins; otherwise the switch decides.
                if (next && (a === "member") !== next.startsWith("/app")) setNext(undefined);
              }}
              next={next}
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
