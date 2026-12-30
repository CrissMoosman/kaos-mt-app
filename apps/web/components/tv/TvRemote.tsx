"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { currentLayout } from "@/lib/layout";
import { ownsRemote, startSpatialNav } from "@/lib/spatialNav";

/**
 * The TV remote on every page: arrows move focus, OK presses, Back goes back
 * (lib/spatialNav.ts). Only on TVs (lib/layout.ts). The timer screens drive
 * the remote themselves, so it stays out of their way.
 */
export function TvRemote() {
  const pathname = usePathname();

  useEffect(() => {
    if (currentLayout() !== "tv") return;
    return startSpatialNav(firstTarget, () => ownsRemote(window.location.pathname));
  }, []);

  // A new page starts with its main button or link selected, ready for OK.
  useEffect(() => {
    if (currentLayout() !== "tv" || ownsRemote(pathname)) return;
    const frame = requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) firstTarget()?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [pathname]);

  return null;
}

/** The first thing to select: a main button, then a link, then anything focusable. */
function firstTarget(): HTMLElement | null {
  const order = [
    "main .btn:not([disabled]):not(.secondary)",
    "main button:not([disabled])",
    "main a[href]",
    "button:not([disabled]), a[href]",
  ];
  for (const selector of order) {
    const el = document.querySelector<HTMLElement>(selector);
    if (el) return el;
  }
  return null;
}
