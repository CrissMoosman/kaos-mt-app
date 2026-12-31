import { describe, expect, it } from "vitest";
import { ROUND_SLIDE_MS, nextSlide } from "../lib/carousel";

describe("round carousel", () => {
  it("moves on every 3 seconds", () => {
    expect(ROUND_SLIDE_MS).toBe(3000);
  });

  it("steps through the rounds and wraps to the first", () => {
    expect(nextSlide(0, 3)).toBe(1);
    expect(nextSlide(1, 3)).toBe(2);
    expect(nextSlide(2, 3)).toBe(0);
  });

  it("stays put with no rounds", () => {
    expect(nextSlide(0, 0)).toBe(0);
  });
});
