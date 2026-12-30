import { describe, expect, it } from "vitest";
import { ownsRemote, pickNext, type Box } from "../lib/spatialNav";

const box = (left: number, top: number, w = 100, h = 60): Box => ({ left, top, right: left + w, bottom: top + h });

// A drawer link on the left, then a 3 × 2 grid of cards.
//   menu   [A] [B] [C]
//          [D] [E] [F]
const menu = box(0, 0, 80, 30);
const A = box(120, 0);
const B = box(240, 0);
const C = box(360, 0);
const D = box(120, 80);
const E = box(240, 80);
const F = box(360, 80);
const all = [menu, A, B, C, D, E, F];

function next(from: Box, dir: "left" | "right" | "up" | "down") {
  const others = all.filter((b) => b !== from);
  const i = pickNext(from, others, dir);
  return i < 0 ? null : others[i];
}

describe("remote arrow navigation", () => {
  it("moves along a row and down a column", () => {
    expect(next(A, "right")).toBe(B);
    expect(next(B, "right")).toBe(C);
    expect(next(B, "down")).toBe(E);
    expect(next(E, "up")).toBe(B);
    expect(next(F, "left")).toBe(E);
  });

  it("goes from the first card to the menu, and stops at the edges", () => {
    expect(next(A, "left")).toBe(menu);
    expect(next(menu, "right")).toBe(A);
    expect(next(C, "right")).toBeNull();
    expect(next(E, "down")).toBeNull();
  });

  it("prefers a card in line over a nearer one off to the side", () => {
    const wide = box(120, 160, 340, 60); // a full-width button below the grid
    const from = box(360, 80);
    expect(pickNext(from, [wide, box(120, 240)], "down")).toBe(0);
  });
});

describe("pages that drive the remote themselves", () => {
  it("leaves the timer screens alone", () => {
    for (const p of ["/tv", "/tv/home", "/tv/local", "/app/play"]) expect(ownsRemote(p)).toBe(true);
    for (const p of ["/", "/app", "/coach", "/builder", "/programs", "/tvguide", "/app/player"]) expect(ownsRemote(p)).toBe(false);
  });
});
