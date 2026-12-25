"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Logo } from "@/components/brand/Logo";
import { supabase } from "@/lib/supabase";
import { homeFor, homeForView, isStaff, navFor, roleLabel, viewModeFor, type NavIcon, type ViewMode } from "@/lib/nav";
import { useViewer, type Viewer } from "@/lib/viewer";

/**
 * The signed-in layout: a menu drawer on the left with the links for this
 * person's role. On wide screens it stays open beside the page; on phones it
 * slides in from the ☰ button.
 *
 * `active` is the href to highlight. `onNavigate` lets a page handle one of its
 * own links without a page load (the member app switches views this way):
 * return true when it was handled.
 */
export function AppShell(props: {
  active: string;
  onNavigate?: (href: string) => boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const viewer = useViewer();
  const [open, setOpen] = useState(false);
  useCloseOnEscape(open, () => setOpen(false));
  const mode = viewModeFor(props.active);
  const staff = isStaff(viewer?.role);
  const home = viewer ? (staff ? homeForView(mode) : homeFor(viewer.role)) : "/";

  return (
    <div className={`shell${open ? " drawer-open" : ""}`}>
      <aside className="drawer" aria-label="Menu">
        <DrawerBody viewer={viewer} active={props.active} onNavigate={props.onNavigate} onClose={() => setOpen(false)} />
      </aside>
      <div className="scrim" onClick={() => setOpen(false)} aria-hidden />
      <div className="shell-main">
        <header className="shell-top">
          <MenuToggle onClick={() => setOpen(true)} />
          <Link href={home} className="shell-top-brand">
            <Logo size={30} />
            <span className="brand">KAOS</span>
          </Link>
          {staff && mode === "member" && (
            <Link href="/coach" className="shell-top-back">
              Back to coach
            </Link>
          )}
        </header>
        <main className={props.className ?? "page"}>{props.children}</main>
      </div>
    </div>
  );
}

/**
 * Just the ☰ button and an overlay drawer, for full-screen tools (the
 * builder, the phone remote) that keep their own header.
 */
export function MenuButton(props: { active: string }) {
  const viewer = useViewer();
  const [open, setOpen] = useState(false);
  useCloseOnEscape(open, () => setOpen(false));
  return (
    <>
      <MenuToggle onClick={() => setOpen(true)} />
      <div className={`shell overlay-only${open ? " drawer-open" : ""}`}>
        <aside className="drawer" aria-label="Menu" aria-hidden={!open}>
          <DrawerBody viewer={viewer} active={props.active} onClose={() => setOpen(false)} />
        </aside>
        <div className="scrim" onClick={() => setOpen(false)} aria-hidden />
      </div>
    </>
  );
}

function MenuToggle(props: { onClick: () => void }) {
  return (
    <button className="menu-toggle" onClick={props.onClick} aria-label="Open menu">
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
        <path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    </button>
  );
}

function DrawerBody(props: {
  viewer: Viewer | null | undefined;
  active: string;
  onNavigate?: (href: string) => boolean;
  onClose: () => void;
}) {
  const { viewer } = props;
  const mode = viewModeFor(props.active);
  const groups = viewer === undefined ? [] : navFor(viewer?.role, mode);

  const signOut = async () => {
    await supabase().auth.signOut();
    window.location.replace("/");
  };

  return (
    <>
      <div className="drawer-head">
        <Link href="/" className="drawer-brand" onClick={props.onClose}>
          <Logo size={44} />
          <span>
            <span className="brand">KAOS</span>
            <span className="muted small drawer-sub">Muay Thai training</span>
          </span>
        </Link>
        <button className="drawer-close" onClick={props.onClose} aria-label="Close menu">
          ×
        </button>
      </div>

      {isStaff(viewer?.role) && <ViewSwitch mode={mode} />}

      <nav className="drawer-nav">
        {groups.map((g) => (
          <div key={g.title} className="drawer-group">
            <p className="drawer-group-title">{g.title}</p>
            {g.items.map((item) => (
              <Link
                key={`${g.title}-${item.href}`}
                href={item.href}
                className={item.href === props.active ? "drawer-link on" : "drawer-link"}
                aria-current={item.href === props.active ? "page" : undefined}
                onClick={(e) => {
                  if (props.onNavigate?.(item.href)) e.preventDefault();
                  props.onClose();
                }}
              >
                <Icon name={item.icon} />
                {item.label}
              </Link>
            ))}
          </div>
        ))}
      </nav>

      <div className="drawer-foot">
        {viewer ? (
          <>
            <span className="drawer-user">
              <span className="drawer-email">{viewer.user.email}</span>
              <span className={`role-badge ${viewer.role ?? "member"}`}>{roleLabel(viewer.role)}</span>
            </span>
            <button className="btn secondary small wide" onClick={() => void signOut()}>
              Sign out
            </button>
          </>
        ) : viewer === null ? (
          <Link className="btn small wide" href="/">
            Sign in
          </Link>
        ) : null}
      </div>
    </>
  );
}

/** Staff only: jump between the coach tools and the member app. */
function ViewSwitch(props: { mode: ViewMode }) {
  const go = (to: ViewMode) => {
    if (to !== props.mode) window.location.assign(homeForView(to));
  };
  return (
    <div className="view-switch" role="group" aria-label="View">
      {(["coach", "member"] as const).map((m) => (
        <button
          key={m}
          type="button"
          className={m === props.mode ? "on" : ""}
          aria-pressed={m === props.mode}
          onClick={() => go(m)}
        >
          {m === "coach" ? "Coach view" : "Member view"}
        </button>
      ))}
    </div>
  );
}

function useCloseOnEscape(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);
}

const ICONS: Record<NavIcon, string> = {
  dashboard: "M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z",
  workouts: "M6 8v8M18 8v8M3 10v4M21 10v4M6 12h12",
  build: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  paste: "M9 4h6v3H9zM7 5H5v15h14V5h-2M8 11h8M8 15h5",
  remote: "M8 3h8v18H8zM12 7v.01M10 11h4M10 14h4",
  tv: "M3 6h18v11H3zM8 21h8M12 17v4",
  members: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-3 3-5 6-5s6 2 6 5M16 5a3 3 0 0 1 0 6M18 15c2 .5 3 2.5 3 5",
  clips: "M4 6h12v12H4zM16 10l4-2v8l-4-2",
  pair: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1",
  history: "M12 7v5l3 2M4 12a8 8 0 1 0 2.3-5.7M4 4v3h3",
  profile: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 4-6 8-6s8 2 8 6",
  home: "M4 11l8-7 8 7M6 10v10h12V10",
  book: "M5 5a2 2 0 0 1 2-2h12v15H7a2 2 0 0 0-2 2zM5 20a2 2 0 0 0 2 1h12v-3M9 7h6M9 10h4",
  calendar: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 10h16M8 2v4M16 2v4M8 14h2M14 14h2M8 17h2",
  star: "M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z",
};

function Icon(props: { name: NavIcon }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden className="drawer-icon">
      <path d={ICONS[props.name]} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
