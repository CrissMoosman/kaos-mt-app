"use client";

import { useEffect, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { hasSupabase, supabase } from "./supabase";
import { GYM_ID, type Role } from "./db";

/** Who is signed in, and their role at the gym (null when they have no active membership row). */
export type Viewer = { user: User; role: Role | null };

export async function loadViewer(): Promise<Viewer | null> {
  if (!hasSupabase()) return null;
  const db = supabase();
  const { data } = await db.auth.getSession();
  const user = data.session?.user;
  // The gym TV signs in anonymously; that isn't a person.
  if (!user || user.is_anonymous) return null;
  const m = await db
    .from("organization_members")
    .select("role, status")
    .eq("organization_id", GYM_ID)
    .eq("user_id", user.id)
    .maybeSingle();
  return { user, role: m.data?.status === "active" ? (m.data.role as Role) : null };
}

/** undefined while loading, null when nobody is signed in. */
export function useViewer(): Viewer | null | undefined {
  const [viewer, setViewer] = useState<Viewer | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    loadViewer()
      .then((v) => live && setViewer(v))
      .catch(() => live && setViewer(null));
    return () => {
      live = false;
    };
  }, []);
  return viewer;
}
