"use client";

import { BLOCK_PRESETS, blockDurationSec, formatClock, type Block } from "@kaos/engine";

export type TemplateRow = { id: string; name: string; block: Omit<Block, "id"> };

/** Pattern presets plus the gym's saved blocks. */
export function AddBlock(props: {
  templates: TemplateRow[];
  onPreset: (presetId: string) => void;
  onTemplate: (t: TemplateRow) => void;
  onArchiveTemplate: (t: TemplateRow) => void;
}) {
  return (
    <div className="add-block">
      <p className="muted small">Pick a shape, then type the exercises.</p>
      <div className="presets">
        {BLOCK_PRESETS.map((p) => (
          <button key={p.id} className="preset" onClick={() => props.onPreset(p.id)}>
            <strong>{p.label}</strong>
            <span className="muted small">{p.hint}</span>
          </button>
        ))}
      </div>
      {props.templates.length > 0 && (
        <>
          <h3>Saved blocks</h3>
          <div className="presets">
            {props.templates.map((t) => (
              <div key={t.id} className="preset saved">
                <button className="preset-main" onClick={() => props.onTemplate(t)}>
                  <strong>{t.name}</strong>
                  <span className="muted small">
                    {formatClock(blockDurationSec({ ...t.block, id: "t" }) * 1000)} ·{" "}
                    {t.block.exercises.map((e) => e.name).filter(Boolean).join(", ") || "Rest"}
                  </span>
                </button>
                <button className="link-btn small" aria-label={`Remove saved block ${t.name}`} onClick={() => props.onArchiveTemplate(t)}>
                  Remove
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
