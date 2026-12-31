/** How long each round shows before the next one (RoundCarousel on a TV). */
export const ROUND_SLIDE_MS = 3000;

/** The slide after `i` of `count`, wrapping back to the first. */
export function nextSlide(i: number, count: number): number {
  return count > 0 ? (i + 1) % count : 0;
}
