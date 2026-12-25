"use client";

import { useMemo } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hasSupabase, supabase } from "@/lib/supabase";
import { useViewer } from "@/lib/viewer";
import { isStaff } from "@/lib/nav";

export type StaffDb =
  | { state: "loading" }
  | { state: "signed-out" }
  | { state: "no-access" }
  | { state: "ready"; db: SupabaseClient };

/** The database client for a coach page, once the viewer is known to be staff. */
export function useStaffDb(): StaffDb {
  const viewer = useViewer();
  const db = useMemo(() => (hasSupabase() ? supabase() : null), []);
  if (viewer === undefined) return { state: "loading" };
  if (!viewer || !db) return { state: "signed-out" };
  if (!isStaff(viewer.role)) return { state: "no-access" };
  return { state: "ready", db };
}
