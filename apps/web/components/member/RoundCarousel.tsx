"use client";

import { useEffect, useState } from "react";
import { blockDurationSec, formatClock, type Workout } from "@kaos/engine";
import { ROUND_SLIDE_MS, nextSlide } from "@/lib/carousel";

/**
 * A workout's rounds one at a time, moving on every 3 seconds, for the TV
 * where the whole list doesn't fit beside the details. Rest blocks are left
 * out. Every slide sits in the same grid cell, so the box is as tall as the
 * longest round and the page never jumps as they change.
 */
export function RoundCarousel(props: { workout: Workout }) {
  const blocks = props.workout.blocks.filter((b) => b.type !== "rest");
  const count = blocks.length;
  const [shown, setShown] = useState(0);
  const at = shown < count ? shown : 0;

  useEffect(() => {
    if (count < 2) return;
    const timer = window.setInterval(() => setShown((i) => nextSlide(i, count)), ROUND_SLIDE_MS);
    return () => window.clearInterval(timer);
  }, [count]);

  if (!count) return null;
  return (
    <section className="round-carousel" aria-roledescription="carousel" aria-label="Rounds">
      <div className="round-slides">
        {blocks.map((b, i) => (
          <article
            key={b.id}
            className={`round-slide${i === at ? " on" : ""}`}
            style={{ borderLeftColor: b.color }}
            aria-hidden={i !== at}
            aria-roledescription="slide"
            aria-label={`${i + 1} of ${count}`}
          >
            <p className="round-count">
              Block {i + 1} of {count}
            </p>
            <div className="round-head">
              <h2>{b.name}</h2>
              <span className="muted">{formatClock(blockDurationSec(b) * 1000)}</span>
            </div>
            <ul>
              {b.exercises.map((e, j) => (
                <li key={j}>
                  {e.name}
                  {e.swappedFrom && <span className="muted small"> · instead of {e.swappedFrom}</span>}
                </li>
              ))}
            </ul>
            {b.rounds > 1 && <p className="muted round-reps">× {b.rounds} rounds</p>}
          </article>
        ))}
      </div>
      {count > 1 && (
        <div className="round-dots" aria-hidden>
          {blocks.map((b, i) => (
            <span key={b.id} className={i === at ? "on" : ""} />
          ))}
        </div>
      )}
    </section>
  );
}
