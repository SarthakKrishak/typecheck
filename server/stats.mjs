// stats.mjs — privacy-friendly usage analytics for the KeyKO relay.
//
// What it records (aggregate daily counters only, last 90 days):
//   • visits: page loads reported by the app's beacon (POST /v), unique
//     visitors, new vs returning, route, referrer site, country, device type
//   • game activity: ranked / CPU / duel bouts, tag team matches, unique
//     players, peak concurrent connections
//
// What it never stores: IP addresses, user agents, names or typed text.
// Unique counts use sha256(dailySalt + ip + userAgent) truncated to 12 hex
// chars; the salt is random, rotates every UTC day and is thrown away with
// the day's hash sets, so visitors can't be linked across days.
//
// Persisted as JSON at STATS_FILE (default ./data/stats.json). Read it with
// GET /stats (Authorization: Bearer $STATS_TOKEN) or the /admin dashboard.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const KEEP_DAYS = 90;
const MAX_SET = 200_000; // unique hashes kept per set per day (memory bound)
const MAX_KEYS = 120; // distinct referrers / countries per day before folding into "other"
const ROUTES = new Set(["arena"]);

export const COUNTERS = ["rankedHuman", "rankedCpu", "duels", "tagTeamRooms", "tagTeamMatches"];

const dayKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

function emptyDay(date) {
  return {
    date,
    visits: 0, visitors: 0, newVisitors: 0, players: 0, arenaPlayers: 0, peakConnections: 0,
    routes: {}, referrers: {}, countries: {}, devices: {},
    counters: Object.fromEntries(COUNTERS.map((c) => [c, 0])),
  };
}

function bump(map, key, n = 1) {
  if (!(key in map) && Object.keys(map).length >= MAX_KEYS) key = "other";
  map[key] = (map[key] || 0) + n;
}

export function deviceOf(ua) {
  const s = String(ua || "");
  if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(s)) return "tablet";
  if (/Mobi|iPhone|iPod|Android|IEMobile|Opera Mini/i.test(s)) return "mobile";
  return "desktop";
}

export const isBot = (ua) => !ua || /bot|crawl|spider|slurp|headless|lighthouse|preview|monitor|curl|wget|python|node-fetch/i.test(String(ua));

export function createStats({ file }) {
  /** @type {Array<ReturnType<typeof emptyDay>>} */
  let days = [];
  let today = null;
  let salt = randomBytes(16).toString("hex");
  let visitorSet = new Set();
  let playerSet = new Set();
  let arenaSet = new Set();
  let dirty = false;
  let saving = null; // the write in flight, if any

  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (Array.isArray(saved?.days)) days = saved.days.filter((d) => d && typeof d.date === "string").slice(-KEEP_DAYS);
    // Today's unique sets survive a restart so they aren't double-counted.
    if (saved?.current?.date === dayKey() && typeof saved.current.salt === "string") {
      salt = saved.current.salt;
      visitorSet = new Set(saved.current.visitors || []);
      playerSet = new Set(saved.current.players || []);
      arenaSet = new Set(saved.current.arena || []);
    }
  } catch { /* first run */ }

  function day() {
    const key = dayKey();
    if (today?.date === key) return today;
    // UTC midnight: new salt, fresh unique sets (yesterday's are discarded).
    if (today) { salt = randomBytes(16).toString("hex"); visitorSet = new Set(); playerSet = new Set(); arenaSet = new Set(); }
    today = days.find((d) => d.date === key) ?? null;
    if (!today) {
      today = emptyDay(key);
      days.push(today);
      if (days.length > KEEP_DAYS) days = days.slice(-KEEP_DAYS);
    }
    for (const c of COUNTERS) today.counters[c] ??= 0;
    dirty = true;
    return today;
  }

  const hash = (ip, ua) => createHash("sha256").update(`${salt}|${ip}|${ua}`).digest("hex").slice(0, 12);
  const addUnique = (set, h) => { if (set.has(h) || set.size >= MAX_SET) return false; set.add(h); return true; };

  return {
    /** A page load reported by the app (POST /v). */
    visit({ ip, ua, country, route, referrer, isNew }) {
      if (isBot(ua)) return;
      const d = day();
      d.visits++;
      if (addUnique(visitorSet, hash(ip, ua))) {
        d.visitors++;
        if (isNew) d.newVisitors++;
        bump(d.devices, deviceOf(ua));
        if (country) bump(d.countries, country);
      }
      bump(d.routes, ROUTES.has(route) ? route : "other");
      if (referrer) bump(d.referrers, referrer);
      dirty = true;
    },
    /** A WebSocket connected (1v1 or tag team). */
    connection(ip, ua, live) {
      const d = day();
      if (addUnique(playerSet, hash(ip, ua))) d.players++;
      if (live > d.peakConnections) d.peakConnections = live;
      dirty = true;
    },
    /** An arena player identified by their public id. */
    arenaPlayer(pid) {
      const d = day();
      if (addUnique(arenaSet, pid)) { d.arenaPlayers++; dirty = true; }
    },
    count(name, n = 1) {
      const d = day();
      d.counters[name] = (d.counters[name] || 0) + n;
      dirty = true;
    },
    snapshot(live) {
      day();
      const totals = emptyDay("all");
      for (const d of days) {
        for (const k of ["visits", "visitors", "newVisitors", "players"]) totals[k] += d[k] || 0;
        totals.peakConnections = Math.max(totals.peakConnections, d.peakConnections || 0);
        for (const c of COUNTERS) totals.counters[c] += d.counters?.[c] || 0;
        for (const k of ["routes", "referrers", "countries", "devices"]) {
          for (const [key, n] of Object.entries(d[k] || {})) totals[k][key] = (totals[k][key] || 0) + n;
        }
      }
      delete totals.date;
      delete totals.arenaPlayers; // distinct per day only (ids aren't kept across days)
      return { generatedAt: new Date().toISOString(), live, today: today, days, totals };
    },
    /** Async, non-blocking save; waits for a write in flight, so shutdown loses nothing. */
    async flush() {
      while (saving) await saving;
      if (!dirty) return;
      dirty = false;
      let done;
      saving = new Promise((r) => { done = r; });
      try {
        await mkdir(dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        await writeFile(tmp, JSON.stringify({
          days,
          current: { date: today?.date, salt, visitors: [...visitorSet], players: [...playerSet], arena: [...arenaSet] },
        }));
        await rename(tmp, file);
      } catch (e) {
        dirty = true;
        console.warn("[race-server] stats save failed:", e?.message);
      } finally {
        saving = null;
        done();
      }
    },
  };
}
