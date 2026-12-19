"use client";

import { useEffect, useState } from "react";
import { formatDuration, parseDuration } from "@/lib/duration";

export { formatDuration, parseDuration };

/**
 * A time field coaches can type the way they think: "45", "1:30" or "2 min".
 * It shows the value as m:ss once they leave the field.
 */
export function DurationInput(props: {
  value: number | undefined;
  onChange: (sec: number | undefined) => void;
  placeholder?: string;
  allowEmpty?: boolean;
  label?: string;
}) {
  const shown = props.value === undefined ? "" : formatDuration(props.value);
  const [text, setText] = useState(shown);
  const [focused, setFocused] = useState(false);
  const [bad, setBad] = useState(false);

  useEffect(() => {
    if (!focused) setText(shown);
  }, [shown, focused]);

  return (
    <input
      className={bad ? "dur bad" : "dur"}
      inputMode="text"
      aria-label={props.label}
      value={text}
      placeholder={props.placeholder}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        const v = e.target.value;
        setText(v);
        if (!v.trim() && props.allowEmpty) {
          setBad(false);
          props.onChange(undefined);
          return;
        }
        const sec = parseDuration(v);
        setBad(sec === null);
        if (sec !== null) props.onChange(sec);
      }}
      onBlur={() => {
        setFocused(false);
        setBad(false);
        setText(shown);
      }}
    />
  );
}
