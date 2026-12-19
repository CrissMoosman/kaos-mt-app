"use client";

import { useMemo, useRef, useState } from "react";
import type { ExerciseRow } from "@/lib/db";
import { rankExercises } from "@/lib/exerciseSearch";

const MAX_SHOWN = 8;

/**
 * Exercise name with search as you type. Picking from the list copies the
 * library exercise in; "Create" adds a new one to the library right here.
 */
export function ExercisePicker(props: {
  value: string;
  library: ExerciseRow[];
  onType: (name: string) => void;
  onPick: (exercise: ExerciseRow) => void;
  onCreate: (name: string) => void;
  autoFocus?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const blurTimer = useRef<number | null>(null);

  const matches = useMemo(() => rankExercises(props.library, props.value).slice(0, MAX_SHOWN), [props.library, props.value]);
  const exact = props.library.some((e) => e.name.toLowerCase() === props.value.trim().toLowerCase());
  const canCreate = props.value.trim().length > 1 && !exact;
  const options = matches.length + (canCreate ? 1 : 0);

  const choose = (i: number) => {
    const e = matches[i];
    if (e) props.onPick(e);
    else if (canCreate) props.onCreate(props.value.trim());
    setOpen(false);
  };

  return (
    <div className="picker">
      <input
        value={props.value}
        placeholder="Search or type an exercise"
        autoFocus={props.autoFocus}
        role="combobox"
        aria-expanded={open && options > 0}
        aria-autocomplete="list"
        onFocus={() => setOpen(true)}
        onBlur={() => {
          blurTimer.current = window.setTimeout(() => setOpen(false), 150);
        }}
        onChange={(e) => {
          props.onType(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (!open || options === 0) return;
          if (e.key === "ArrowDown") {
            setActive((a) => (a + 1) % options);
            e.preventDefault();
          } else if (e.key === "ArrowUp") {
            setActive((a) => (a - 1 + options) % options);
            e.preventDefault();
          } else if (e.key === "Enter") {
            choose(active);
            e.preventDefault();
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
      />
      {open && options > 0 && (
        <ul className="picker-list" role="listbox">
          {matches.map((e, i) => (
            <li
              key={e.id}
              role="option"
              aria-selected={i === active}
              className={i === active ? "on" : ""}
              onMouseDown={(ev) => {
                ev.preventDefault();
                choose(i);
              }}
            >
              <span>{e.name}</span>
              {e.equipment.length > 0 && <span className="tag">{e.equipment.join(", ")}</span>}
            </li>
          ))}
          {canCreate && (
            <li
              role="option"
              aria-selected={active === matches.length}
              className={active === matches.length ? "on create" : "create"}
              onMouseDown={(ev) => {
                ev.preventDefault();
                choose(matches.length);
              }}
            >
              Create “{props.value.trim()}”
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
