/*
 * Offline support for the gym TV and the member app. With this, a TV that
 * reloads (or is turned off and on) while the internet is down still opens
 * /tv, and a member's phone still opens the workout it was playing; both pages
 * resume from what they saved in the browser.
 *
 * - The pages: network first, so a new version arrives as soon as it's
 *   deployed; the cached copy when offline.
 * - /_next/static files: cache first. Their names change with every build,
 *   so a cached file never goes stale.
 * - Everything else (the database, other sites) is left alone.
 */
// One script, registered twice: scope /tv for the gym TV, scope /app for
// the member app (whose workouts must finish with no signal).
const SCOPE = new URL(self.registration.scope).pathname.replace(/\/$/, "");
const KIND = SCOPE === "/app" ? "app" : "tv";
const CACHE = KIND === "app" ? "kaos-app-v1" : "kaos-tv-v2";
const PAGES = KIND === "app" ? ["/app", "/app/play"] : ["/tv", "/tv/local"];
const PAGE_TIMEOUT_MS = 4000;

// Cache the TV pages and every script and style they load, so the first
// visit is enough to open offline later.
async function precache() {
  const cache = await caches.open(CACHE);
  const assets = new Set();
  for (const page of PAGES) {
    try {
      const res = await fetch(page, { cache: "no-store" });
      if (!res.ok) continue;
      const html = await res.clone().text();
      await cache.put(page, res);
      for (const m of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+)"/g)) assets.add(m[1]);
    } catch {
      // offline while installing: try again next time
    }
  }
  await Promise.all(
    [...assets].map((a) =>
      cache.match(a).then((hit) => hit || fetch(a).then((r) => (r.ok ? cache.put(a, r) : undefined)).catch(() => undefined)),
    ),
  );
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(precache());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(`kaos-${KIND}-`) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
    return;
  }

  if (req.mode === "navigate" && PAGES.includes(url.pathname)) {
    event.respondWith(
      new Promise((resolve) => {
        let settled = false;
        const fallback = () =>
          caches.match(url.pathname).then((hit) => {
            if (!settled && hit) {
              settled = true;
              resolve(hit);
            }
            return hit;
          });
        const timer = setTimeout(fallback, PAGE_TIMEOUT_MS);
        fetch(req)
          .then((res) => {
            clearTimeout(timer);
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(url.pathname, copy));
            }
            if (!settled) {
              settled = true;
              resolve(res);
            }
          })
          .catch(() => {
            clearTimeout(timer);
            fallback().then((hit) => {
              if (!settled) {
                settled = true;
                resolve(hit || Response.error());
              }
            });
          });
      }),
    );
  }
});
