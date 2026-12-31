/**
 * Arrow-key navigation for TV remotes: ◀ ▲ ▶ ▼ move focus to the nearest
 * button or link that way, OK presses it, Back goes back. TV browsers don't
 * reliably do this for web pages themselves.
 */

export type Direction = "left" | "right" | "up" | "down";

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Index of the box to move to from `from`, or -1. A box counts if it lies
 * that way; the nearest wins, and boxes in line with `from` (sharing a row
 * for left/right, a column for up/down) beat ones off to the side.
 */
export function pickNext(from: Box, boxes: Box[], dir: Direction): number {
  const fx = (from.left + from.right) / 2;
  const fy = (from.top + from.bottom) / 2;
  let best = -1;
  let bestScore = Infinity;
  boxes.forEach((b, i) => {
    const cx = (b.left + b.right) / 2;
    const cy = (b.top + b.bottom) / 2;
    // How far it is that way (edge to edge), and how far off to the side.
    let along: number;
    let side: number;
    let overlaps: boolean;
    switch (dir) {
      case "right":
        if (cx <= fx || b.left < from.right - 4) return;
        along = b.left - from.right;
        side = Math.abs(cy - fy);
        overlaps = b.top < from.bottom && b.bottom > from.top;
        break;
      case "left":
        if (cx >= fx || b.right > from.left + 4) return;
        along = from.left - b.right;
        side = Math.abs(cy - fy);
        overlaps = b.top < from.bottom && b.bottom > from.top;
        break;
      case "down":
        if (cy <= fy || b.top < from.bottom - 4) return;
        along = b.top - from.bottom;
        side = Math.abs(cx - fx);
        overlaps = b.left < from.right && b.right > from.left;
        break;
      case "up":
        if (cy >= fy || b.bottom > from.top + 4) return;
        along = from.top - b.bottom;
        side = Math.abs(cx - fx);
        overlaps = b.left < from.right && b.right > from.left;
        break;
    }
    const score = Math.max(0, along) + side * (overlaps ? 0.3 : 2) + (overlaps ? 0 : 400);
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

/** Timer screens with their own remote keys: the gym TV, the home TV and the member player. */
export function ownsRemote(pathname: string): boolean {
  return /^\/tv(\/|$)/.test(pathname) || /^\/app\/play(\/|$)/.test(pathname);
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]';

const KEYS: Record<number, Direction> = { 37: "left", 38: "up", 39: "right", 40: "down" };
const OK = 13;
/** LG remote Back. Escape and Backspace do the same on a keyboard. */
const BACK = [461, 27, 8];

function visible(el: HTMLElement): boolean {
  if (el.closest("[aria-hidden='true'], .scrim")) return false;
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  const style = window.getComputedStyle(el);
  return style.visibility !== "hidden" && style.display !== "none";
}

function isTyping(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA") return true;
  return el.tagName === "INPUT" && !["checkbox", "radio", "button", "submit"].includes((el as HTMLInputElement).type);
}

/**
 * Starts remote navigation on the page. `first` picks what to focus when
 * nothing is focused yet; while `skip` is true the page handles the remote
 * itself. Returns a function that stops it.
 */
export function startSpatialNav(first: () => HTMLElement | null, skip: () => boolean = () => false): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || skip()) return;
    const active = document.activeElement as HTMLElement | null;
    const typing = isTyping(active);

    if (BACK.includes(e.keyCode)) {
      // An open dialog closes itself on Back; don't leave the page too.
      if (typing || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      e.preventDefault();
      window.history.back();
      return;
    }
    // OK on a switch or checkbox flips it (the browser only does that for Space).
    if (e.keyCode === OK && active instanceof HTMLInputElement && active.type === "checkbox") {
      e.preventDefault();
      active.click();
      return;
    }

    const dir = KEYS[e.keyCode];
    if (!dir) return;
    // In a text box, ◀ ▶ move the cursor; ▲ ▼ still leave it.
    if (typing && (dir === "left" || dir === "right")) return;
    e.preventDefault();

    const current = active && active !== document.body && visible(active) ? active : null;
    if (!current) {
      (first() ?? (document.querySelector(FOCUSABLE) as HTMLElement | null))?.focus();
      return;
    }
    const all = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el !== current && visible(el));
    const at = pickNext(current.getBoundingClientRect(), all.map((el) => el.getBoundingClientRect()), dir);
    const next = all[at];
    if (next) {
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else if (dir === "up" || dir === "down") {
      // Nothing more that way: scroll the page so long text can still be read.
      window.scrollBy(0, (dir === "down" ? 1 : -1) * Math.round(window.innerHeight * 0.6));
    }
  };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}
