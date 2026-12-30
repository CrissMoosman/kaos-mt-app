/**
 * Phone or TV layout. TVs are spotted by their browser's user agent (LG webOS,
 * Samsung Tizen, Android/Google TV, Fire TV, Roku, Chromecast…), and anyone can
 * force a layout with ?layout=tv or ?layout=phone, which this browser then
 * remembers (?layout=auto goes back to detecting).
 *
 * The choice is made by a tiny script in <head> before the page draws, and
 * lands on <html data-layout="tv|phone">, so CSS picks the layout with no flash.
 */

export type Layout = "tv" | "phone";

export const LAYOUT_STORAGE_KEY = "kaos.layout";

/** Case-insensitive markers of a TV browser. */
const TV_UA = String.raw`web0s|webos|smart-?tv|tizen|netcast|hbbtv|bravia|viera|vidaa|roku|crkey|google ?tv|android ?tv|apple ?tv|opera tv|philipstv|nettv|tvos`;
/** Amazon Fire TV models (AFTS, AFTMM, AFTKA…). Case matters: "aft" is in ordinary words. */
const FIRE_TV_UA = String.raw`\bAFT[A-Z0-9]{1,5}\b`;

export function isTvUserAgent(ua: string): boolean {
  return new RegExp(TV_UA, "i").test(ua) || new RegExp(FIRE_TV_UA).test(ua);
}

/** The layout for this user agent, a ?layout= value, and a remembered choice. */
export function chooseLayout(ua: string, query: string | null, stored: string | null): Layout {
  if (query === "tv" || query === "phone") return query;
  if (query !== "auto" && (stored === "tv" || stored === "phone")) return stored;
  return isTvUserAgent(ua) ? "tv" : "phone";
}

/** Runs in <head> before the first paint. Mirrors chooseLayout. */
export const LAYOUT_SCRIPT = `(function(){try{var K=${JSON.stringify(LAYOUT_STORAGE_KEY)};var q=new URLSearchParams(location.search).get("layout");if(q==="tv"||q==="phone")localStorage.setItem(K,q);else if(q==="auto")localStorage.removeItem(K);var s=localStorage.getItem(K);var ua=navigator.userAgent;var tv=s==="tv"||s==="phone"?s==="tv":new RegExp(${JSON.stringify(TV_UA)},"i").test(ua)||new RegExp(${JSON.stringify(FIRE_TV_UA)}).test(ua);document.documentElement.setAttribute("data-layout",tv?"tv":"phone")}catch(e){}})();`;

/** The layout the head script chose; "phone" before it has run (on the server). */
export function currentLayout(): Layout {
  if (typeof document === "undefined") return "phone";
  return document.documentElement.getAttribute("data-layout") === "tv" ? "tv" : "phone";
}
