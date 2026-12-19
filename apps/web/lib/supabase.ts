"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

/** True when the app has Supabase settings. Without them, only the offline TV works. */
export function hasSupabase(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

/**
 * The browser's Supabase client. In local development the database runs on
 * this computer, so when the page is opened from another device (the gym TV
 * at http://192.168.x.x:3000) the database address follows the page's host.
 */
export function supabase(): SupabaseClient {
  if (client) return client;
  let url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  if (!url || !key) throw new Error("Supabase is not configured. Copy apps/web/.env.example to .env.local.");

  if (typeof window !== "undefined") {
    const u = new URL(url);
    const localDb = u.hostname === "127.0.0.1" || u.hostname === "localhost";
    const page = window.location.hostname;
    if (localDb && page !== "localhost" && page !== "127.0.0.1") {
      u.hostname = page;
      url = u.toString().replace(/\/$/, "");
    }
  }

  client = createClient(url, key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    realtime: { params: { eventsPerSecond: 20 } },
  });
  return client;
}
