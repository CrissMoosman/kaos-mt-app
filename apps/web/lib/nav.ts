import type { Role } from "./db";

/** The menu drawer's links, by who is signed in. Kept free of React so it can be tested. */

export type NavIcon =
  | "dashboard"
  | "workouts"
  | "build"
  | "paste"
  | "remote"
  | "tv"
  | "members"
  | "clips"
  | "pair"
  | "history"
  | "profile"
  | "home"
  | "star"
  | "book"
  | "calendar";

export type NavItem = { href: string; label: string; icon: NavIcon };
export type NavGroup = { title: string; items: NavItem[] };

export type Audience = "member" | "staff";

export function isStaff(role: Role | null | undefined): boolean {
  return role === "admin" || role === "coach";
}

/** Where someone lands after signing in. */
export function homeFor(role: Role | null | undefined): "/coach" | "/app" {
  return isStaff(role) ? "/coach" : "/app";
}

export function roleLabel(role: Role | null | undefined): string {
  return role === "admin" ? "Admin" : role === "coach" ? "Coach" : "Member";
}

/**
 * Staff switch between the coach tools and the member app. Which one they're
 * in follows the page: the member app lives under /app.
 */
export type ViewMode = "coach" | "member";

export function viewModeFor(path: string): ViewMode {
  return path === "/app" || path.startsWith("/app?") || path.startsWith("/app/") ? "member" : "coach";
}

/** Where the switch takes staff for each view. */
export function homeForView(mode: ViewMode): "/coach" | "/app" {
  return mode === "member" ? "/app" : "/coach";
}

export function navFor(role: Role | null | undefined, mode: ViewMode = "coach"): NavGroup[] {
  const member: NavGroup = {
    title: "Train",
    items: [
      { href: "/app", label: "Workouts", icon: "workouts" },
      { href: "/app?view=program", label: "My program", icon: "calendar" },
      { href: "/app?view=history", label: "History", icon: "history" },
      { href: "/app?view=profile", label: "Profile & TV", icon: "profile" },
    ],
  };
  // Members, and staff looking at the member app, get just the member pages.
  if (!isStaff(role) || mode === "member") return [member];

  const gym: NavItem[] = [
    { href: "/coach#rooms", label: "Rooms & TVs", icon: "tv" },
    { href: "/coach#members", label: "Members", icon: "members" },
    { href: "/coach#clips", label: "Exercise clips", icon: "clips" },
  ];
  if (role === "admin") gym.splice(1, 0, { href: "/coach#pair-tv", label: "Pair a TV", icon: "pair" });

  return [
    {
      title: "Coach",
      items: [
        { href: "/coach", label: "Dashboard", icon: "dashboard" },
        { href: "/coach#workouts", label: "Workouts", icon: "workouts" },
        { href: "/coach#library", label: "Library & featured", icon: "star" },
        { href: "/programs", label: "Training programs", icon: "calendar" },
        { href: "/builder", label: "Build a workout", icon: "build" },
        { href: "/paste", label: "Paste a workout", icon: "paste" },
        { href: "/coach#abbreviations", label: "Abbreviations", icon: "book" },
        { href: "/remote", label: "Phone remote", icon: "remote" },
      ],
    },
    { title: role === "admin" ? "Gym admin" : "Gym", items: gym },
  ];
}
