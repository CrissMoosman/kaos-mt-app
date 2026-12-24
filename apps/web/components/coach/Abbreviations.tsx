"use client";

import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MAX_MEANING_LENGTH, MAX_TERM_LENGTH } from "@kaos/engine";
import { errorText } from "@/lib/db";
import { addAbbreviation, loadAbbreviations, removeAbbreviation, updateAbbreviation, type Abbreviation } from "@/lib/abbreviations";

/**
 * The gym's abbreviation list: add, change and remove terms. Used on the coach
 * dashboard and, folded away, on the paste page.
 */
export function AbbreviationList(props: {
  db: SupabaseClient;
  items: Abbreviation[];
  /** Reloads the list after a change. */
  onChanged: () => Promise<void>;
}) {
  const { db, items } = props;
  const [term, setTerm] = useState("");
  const [meaning, setMeaning] = useState("");
  const [editing, setEditing] = useState<{ id: string; term: string; meaning: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (f: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    let ok = true;
    try {
      await f();
    } catch (e) {
      setError(errorText(e));
      ok = false;
    }
    await props.onChanged();
    setBusy(false);
    return ok;
  };

  return (
    <div className="abbrev">
      {error && <p className="error">{error}</p>}
      {items.length === 0 && <p className="muted small">No abbreviations yet.</p>}
      <ul className="category-list abbrev-list">
        {items.map((a) =>
          editing?.id === a.id ? (
            <li key={a.id}>
              <form
                className="abbrev-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const { term: t, meaning: m } = editing;
                  void run(() => updateAbbreviation(db, a.id, t, m)).then((ok) => ok && setEditing(null));
                }}
              >
                <input
                  aria-label="Abbreviation"
                  value={editing.term}
                  maxLength={MAX_TERM_LENGTH}
                  onChange={(e) => setEditing({ ...editing, term: e.target.value })}
                  autoFocus
                />
                <input
                  aria-label="Meaning"
                  value={editing.meaning}
                  maxLength={MAX_MEANING_LENGTH}
                  onChange={(e) => setEditing({ ...editing, meaning: e.target.value })}
                />
                <button className="btn secondary" disabled={busy}>
                  Save
                </button>
                <button type="button" className="link-btn" onClick={() => setEditing(null)}>
                  Cancel
                </button>
              </form>
            </li>
          ) : (
            <li key={a.id}>
              <strong>{a.term}</strong> <span>= {a.meaning}</span>{" "}
              <button className="link-btn" onClick={() => setEditing({ id: a.id, term: a.term, meaning: a.meaning })}>
                Edit
              </button>{" "}
              <button
                className="link-btn"
                onClick={() => {
                  if (window.confirm(`Remove “${a.term}”? Workouts already published keep their meaning.`))
                    void run(() => removeAbbreviation(db, a.id));
                }}
              >
                Remove
              </button>
            </li>
          ),
        )}
      </ul>
      <form
        className="abbrev-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => addAbbreviation(db, term, meaning)).then((ok) => {
            if (!ok) return;
            setTerm("");
            setMeaning("");
          });
        }}
      >
        <label className="field">
          <span>Abbreviation</span>
          <input value={term} maxLength={MAX_TERM_LENGTH} onChange={(e) => setTerm(e.target.value)} placeholder="SDHP" />
        </label>
        <label className="field grow">
          <span>Means</span>
          <input
            value={meaning}
            maxLength={MAX_MEANING_LENGTH}
            onChange={(e) => setMeaning(e.target.value)}
            placeholder="Sumo deadlift high pull"
          />
        </label>
        <button className="btn secondary" disabled={busy || !term.trim() || !meaning.trim()}>
          Add
        </button>
      </form>
    </div>
  );
}

/** The coach dashboard's section, which loads the list itself. */
export function AbbreviationsSection(props: { db: SupabaseClient }) {
  const { db } = props;
  const [items, setItems] = useState<Abbreviation[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await loadAbbreviations(db));
    } catch (e) {
      setError(errorText(e));
    }
  }, [db]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section id="abbreviations">
      <h2>Abbreviations</h2>
      <p className="muted">
        Write workouts the short way (<code>KB SDHP</code>). The TV and members’ phones show what each abbreviation means
        under the exercise, and on the workout’s start screen.
      </p>
      {error && <p className="error">{error}</p>}
      <div className="card">
        <AbbreviationList db={db} items={items} onChanged={load} />
      </div>
    </section>
  );
}
