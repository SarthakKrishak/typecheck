import { inject } from "@vercel/analytics";
import { getRaceHttpUrl } from "./raceUrl";

/* ═══════════════════════════════════════════════════════════════════
   Usage analytics — both cookie-free, no personal data.
   1. Vercel Web Analytics: page views, visitors, countries, devices,
      referrers (dashboard: Vercel project → Analytics). Served from this
      site's own origin (/_vercel/insights), so the CSP needs no change.
   2. One "visit" beacon to the KeyKO relay (POST /v): feeds the relay's
      /admin dashboard next to live player counts and game activity.
   Both are skipped when the browser sends Do Not Track / Global Privacy Control.
   ═══════════════════════════════════════════════════════════════════ */

const SEEN_KEY = "keyko_seen_v1";

function optedOut(): boolean {
  try {
    const n = navigator as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
    const w = window as Window & { doNotTrack?: string };
    return n.globalPrivacyControl === true || n.doNotTrack === "1" || w.doNotTrack === "1" || n.msDoNotTrack === "1";
  } catch {
    return false;
  }
}

function route(): "arena" | "classic" | "overlay" {
  const path = location.pathname.replace(/\/$/, "");
  if (path.endsWith("/overlay")) return "overlay";
  if (path.endsWith("/classic")) return "classic";
  return "arena";
}

/** The referring site's host, only when it's another site. */
function referrerHost(): string {
  try {
    if (!document.referrer) return "";
    const host = new URL(document.referrer).hostname;
    return host && host !== location.hostname ? host.slice(0, 80) : "";
  } catch {
    return "";
  }
}

export function startAnalytics() {
  if (optedOut()) return;
  // Production only on Vercel; logs to the console in `vite dev`.
  try { inject({ mode: import.meta.env.PROD ? "production" : "development", debug: false }); } catch { /* blocked */ }

  const base = getRaceHttpUrl();
  if (!base) return;
  let isNew = false;
  try {
    isNew = !localStorage.getItem(SEEN_KEY);
    if (isNew) localStorage.setItem(SEEN_KEY, "1");
  } catch { /* storage blocked: count as returning */ }
  const body = JSON.stringify({ p: route(), r: referrerHost(), n: isNew ? 1 : 0 });
  try {
    // sendBeacon survives the tab closing and is a CORS "simple" request.
    if (navigator.sendBeacon?.(`${base}/v`, body)) return;
  } catch { /* fall back to fetch */ }
  void fetch(`${base}/v`, { method: "POST", body, keepalive: true, headers: { "content-type": "text/plain" } }).catch(() => {});
}
