"use client";

import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { GYM_ID, errorText } from "@/lib/db";
import { CLIP_BUCKET } from "@/lib/clips";

type Row = {
  id: string;
  name: string;
  equipment: string[];
  clip_path: string | null;
  exercise_alternatives: { name: string; clip_path: string | null }[];
};

const MAX_MB = 15;
const TYPES = "video/mp4,video/webm,video/quicktime,image/gif,image/webp";

/** Coach page: short demo loops for library exercises and their bodyweight versions. */
export function ExerciseClips(props: { db: SupabaseClient }) {
  const { db } = props;
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const load = useCallback(async () => {
    const { data, error } = await db
      .from("exercises")
      .select("id, name, equipment, clip_path, exercise_alternatives(name, clip_path)")
      .eq("organization_id", GYM_ID)
      .is("archived_at", null)
      .order("name");
    if (error) setError(errorText(error));
    const list = (data ?? []) as Row[];
    // Kettlebell moves first: those are the ones home members swap.
    list.sort((a, b) => Number(b.equipment.includes("Kettlebell")) - Number(a.equipment.includes("Kettlebell")));
    setRows(list);
  }, [db]);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = async (row: Row, which: "move" | "bodyweight", file: File) => {
    setError(null);
    if (file.size > MAX_MB * 1024 * 1024) {
      setError(`Clips must be under ${MAX_MB} MB. Trim it to a few seconds that loop.`);
      return;
    }
    const ext = (file.name.split(".").pop() ?? "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
    // A new name each time, so phones that cached the old clip pick up the new one.
    const path = `${GYM_ID}/${row.id}${which === "bodyweight" ? "-bodyweight" : ""}-${Date.now()}.${ext}`;
    setBusy(`${row.id}-${which}`);
    try {
      const up = await db.storage.from(CLIP_BUCKET).upload(path, file, { contentType: file.type || undefined });
      if (up.error) throw up.error;
      const old = which === "move" ? row.clip_path : row.exercise_alternatives[0]?.clip_path;
      const save =
        which === "move"
          ? await db.from("exercises").update({ clip_path: path }).eq("id", row.id)
          : await db.from("exercise_alternatives").update({ clip_path: path }).eq("exercise_id", row.id).eq("kind", "bodyweight");
      if (save.error) throw save.error;
      if (old) await db.storage.from(CLIP_BUCKET).remove([old]);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(null);
  };

  const remove = async (row: Row, which: "move" | "bodyweight") => {
    const old = which === "move" ? row.clip_path : row.exercise_alternatives[0]?.clip_path;
    if (!old || !window.confirm("Remove this clip?")) return;
    const save =
      which === "move"
        ? await db.from("exercises").update({ clip_path: null }).eq("id", row.id)
        : await db.from("exercise_alternatives").update({ clip_path: null }).eq("exercise_id", row.id).eq("kind", "bodyweight");
    if (save.error) setError(errorText(save.error));
    else await db.storage.from(CLIP_BUCKET).remove([old]);
    await load();
  };

  const preview = async (path: string) => {
    const { data, error } = await db.storage.from(CLIP_BUCKET).createSignedUrl(path, 600);
    if (error) setError(errorText(error));
    else window.open(data.signedUrl, "_blank", "noopener");
  };

  const shown = (rows ?? []).filter((r) => !filter.trim() || r.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const withClip = (rows ?? []).reduce(
    (n, r) => n + (r.clip_path ? 1 : 0) + (r.exercise_alternatives[0]?.clip_path ? 1 : 0),
    0,
  );
  const slots = (rows ?? []).reduce((n, r) => n + 1 + (r.exercise_alternatives[0] ? 1 : 0), 0);

  const cell = (row: Row, which: "move" | "bodyweight") => {
    const path = which === "move" ? row.clip_path : row.exercise_alternatives[0]?.clip_path;
    const id = `${row.id}-${which}`;
    return (
      <>
        {path ? (
          <>
            <button className="link-btn" onClick={() => void preview(path)}>
              Watch
            </button>{" "}
            <button className="link-btn danger" onClick={() => void remove(row, which)}>
              Remove
            </button>{" "}
          </>
        ) : (
          <span className="muted small">no clip </span>
        )}
        <label className="link-btn upload-label">
          {busy === id ? "Uploading…" : path ? "Replace" : "Upload"}
          <input
            type="file"
            accept={TYPES}
            hidden
            disabled={!!busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void upload(row, which, f);
            }}
          />
        </label>
      </>
    );
  };

  return (
    <section id="clips">
      <div className="section-head">
        <h2>Exercise clips</h2>
      </div>
      <p className="muted">
        Short loops (a few seconds, MP4, WebM or GIF, under {MAX_MB} MB) that play in the member app while the move is on.
        Members download them before they start, so they keep working with no signal. {rows && `${withClip} of ${slots} moves and bodyweight versions have a clip.`}
      </p>
      {error && <p className="error">{error}</p>}
      <label className="field">
        <span>Find a move</span>
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="e.g. swing" />
      </label>
      <table className="member-table">
        <thead>
          <tr>
            <th>Move</th>
            <th>Clip</th>
            <th>Bodyweight version</th>
            <th>Clip</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id}>
              <td>{r.name}</td>
              <td>{cell(r, "move")}</td>
              <td>{r.exercise_alternatives[0]?.name ?? <span className="muted small">none</span>}</td>
              <td>{r.exercise_alternatives[0] ? cell(r, "bodyweight") : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows && rows.length === 0 && <p className="muted">The exercise library is empty. Moves are added from the builder.</p>}
    </section>
  );
}
