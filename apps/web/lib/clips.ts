import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Exercise demo clips. Before a member starts, every clip the workout needs
 * is downloaded into the browser's Cache Storage, so the workout keeps its
 * clips with no signal (and after a reload). Clips are keyed by lower-cased
 * exercise name, matching `workout_clips`.
 */

export const CLIP_BUCKET = "exercise-clips";
const CACHE = "kaos-clips-v1";
const cacheKey = (path: string) => `/__clips/${path}`;

export type ClipPaths = Record<string, string>;

export const clipKey = (name: string) => name.trim().toLowerCase();

function cachesAvailable(): boolean {
  return typeof window !== "undefined" && "caches" in window;
}

/** Downloads the workout's clips (skipping ones already cached). */
export async function prepareClips(
  db: SupabaseClient,
  versionId: string,
  onProgress?: (done: number, total: number) => void,
): Promise<{ paths: ClipPaths; failed: number }> {
  const { data, error } = await db.rpc("workout_clips", { p_version_id: versionId });
  if (error) throw error;
  const paths = (data ?? {}) as ClipPaths;
  const unique = [...new Set(Object.values(paths))];
  let done = 0;
  let failed = 0;
  onProgress?.(0, unique.length);
  const cache = cachesAvailable() ? await caches.open(CACHE) : null;
  await Promise.all(
    unique.map(async (path) => {
      try {
        if (cache && (await cache.match(cacheKey(path)))) return;
        const { data: blob, error: e } = await db.storage.from(CLIP_BUCKET).download(path);
        if (e || !blob) throw e ?? new Error("no data");
        await cache?.put(cacheKey(path), new Response(blob, { headers: { "content-type": blob.type || "video/mp4" } }));
      } catch {
        failed++;
      } finally {
        onProgress?.(++done, unique.length);
      }
    }),
  );
  return { paths, failed };
}

/** Object URLs for the cached clips, by exercise name. Call `release` when done. */
export async function openClips(paths: ClipPaths): Promise<{ urls: Record<string, string>; release: () => void }> {
  const urls: Record<string, string> = {};
  const made: string[] = [];
  if (cachesAvailable()) {
    const cache = await caches.open(CACHE);
    const byPath: Record<string, string> = {};
    for (const [name, path] of Object.entries(paths)) {
      if (!byPath[path]) {
        const hit = await cache.match(cacheKey(path));
        if (!hit) continue;
        byPath[path] = URL.createObjectURL(await hit.blob());
        made.push(byPath[path]);
      }
      urls[name] = byPath[path];
    }
  }
  return { urls, release: () => made.forEach((u) => URL.revokeObjectURL(u)) };
}

export function isImageClip(path: string): boolean {
  return /\.(gif|webp)$/i.test(path);
}
