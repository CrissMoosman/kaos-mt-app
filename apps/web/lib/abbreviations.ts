import type { SupabaseClient } from "@supabase/supabase-js";
import { MAX_MEANING_LENGTH, MAX_TERM_LENGTH, type GlossaryEntry } from "@kaos/engine";
import { GYM_ID } from "./gym";

/** The gym's abbreviations (SDHP = Sumo deadlift high pull), kept by coaches. */
export type Abbreviation = GlossaryEntry & { id: string };

export async function loadAbbreviations(db: SupabaseClient): Promise<Abbreviation[]> {
  const { data, error } = await db
    .from("workout_abbreviations")
    .select("id, term, meaning")
    .eq("organization_id", GYM_ID)
    .order("term");
  if (error) throw error;
  return (data ?? []) as Abbreviation[];
}

function clean(term: string, meaning: string): { term: string; meaning: string } {
  const t = term.trim();
  const m = meaning.trim();
  if (!t || !m) throw new Error("Fill in both the abbreviation and what it means.");
  if (t.includes("=")) throw new Error("An abbreviation can’t contain “=”.");
  if (t.length > MAX_TERM_LENGTH) throw new Error(`Keep the abbreviation to ${MAX_TERM_LENGTH} characters.`);
  if (m.length > MAX_MEANING_LENGTH) throw new Error(`Keep the meaning to ${MAX_MEANING_LENGTH} characters.`);
  return { term: t, meaning: m };
}

function abbreviationError(e: { code?: string; message: string }, term: string): Error {
  return e.code === "23505" ? new Error(`“${term}” is already on the list.`) : new Error(e.message);
}

export async function addAbbreviation(db: SupabaseClient, term: string, meaning: string): Promise<void> {
  const row = clean(term, meaning);
  const { error } = await db.from("workout_abbreviations").insert({ organization_id: GYM_ID, ...row });
  if (error) throw abbreviationError(error, row.term);
}

export async function updateAbbreviation(db: SupabaseClient, id: string, term: string, meaning: string): Promise<void> {
  const row = clean(term, meaning);
  const { error } = await db.from("workout_abbreviations").update(row).eq("id", id);
  if (error) throw abbreviationError(error, row.term);
}

export async function removeAbbreviation(db: SupabaseClient, id: string): Promise<void> {
  const { error } = await db.from("workout_abbreviations").delete().eq("id", id);
  if (error) throw error;
}
