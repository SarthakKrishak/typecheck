// race-server.mjs — authoritative WebSocket relay for KeyKO races + arena.
//
// Why this exists: PeerJS/WebRTC (0.peerjs.com cloud signaling) is flaky —
// NAT traversal fails, the free cloud 503s, and rooms silently degrade to
// same-device-only "offline demo". This server is a tiny star relay: every
// client holds ONE plain WebSocket, the server validates + fans out roster /
// countdown / progress. No typing data is persisted; rooms live in memory.
//
// Run:
//   npm run race-server            (defaults to PORT 8787)
//   PORT=8787 npm run race-server
// Deploy anywhere that keeps a process alive (Render / Railway / Fly / VPS):
//   node server/race-server.mjs
// Then point the frontend at it:
//   VITE_RACE_WS_URL=wss://your-host/  npm run build
// Local dev needs nothing — the app tries ws://<hostname>:8787 automatically
// on localhost and falls back to P2P when the server isn't running.
//
// Environment (all optional):
//   PORT                     listen port (8787)
//   ALLOWED_ORIGINS          comma-separated Origin allow-list for WebSockets
//   TRUST_PROXY              auto | cloudflare | fly | xff | none — which proxy
//                            header carries the real client IP (see clientIp)
//   LEADERBOARD_FILE         ./data/leaderboard.json
//   STATS_FILE               ./data/stats.json
//   STATS_TOKEN              enables GET /stats and the /admin dashboard
//   RACE_MAX_CONNECTIONS / RACE_MAX_CONN_PER_IP / RACE_MAX_ROOMS / TT_MAX_ROOMS
//
// Race protocol (JSON, all messages have string `t`):
//   c->s  {t:"create", v:1, code, name, clientId, words[], limit, passcode, mode}
//   c->s  {t:"join",   v:1, code, name, clientId, passcode}
//   c->s  {t:"progress", p, wpm, finished}
//   c->s  {t:"start"}            (host only — resets + countdowns everyone)
//   c->s  {t:"bye"} | {t:"ping", now}
//   s->c  {t:"welcome", youId, roster, words, limit, isPrivate, mode, startsAt, startsIn}
//   s->c  {t:"roster", players} | {t:"countdown", startsAt, startsIn} | {t:"allDone"}
//   s->c  {t:"reject", reason} | {t:"hostLeft"} | {t:"hostMigrated", newHostId}
//   s->c  {t:"pong", now}
// `startsIn` (ms, relative) is what clients should use: wall clocks differ
// between devices. `startsAt` stays for older clients.
// A `welcome` resolves the join; anything else before it is a lobby failure.

import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { FIGHT_WORDS } from "./words.mjs";
import { createStats } from "./stats.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// ── Network trust ────────────────────────────────────────────────────
// Proxy headers are only believed when this server really sits behind
// that proxy; otherwise any client could send its own CF-Connecting-IP /
// X-Forwarded-For and dodge the per-IP limits.
//   cloudflare: CF-Connecting-IP (Cloudflare overwrites it). Render's
//               *.onrender.com edge is Cloudflare, so "auto" picks this there.
//   fly:        Fly-Client-IP (set by Fly's proxy).
//   xff:        the RIGHTMOST X-Forwarded-For hop (appended by your proxy).
//   none:       the TCP peer address (direct exposure, VPS, local dev).
const TRUST_PROXY = (() => {
  const v = String(process.env.TRUST_PROXY || "auto").trim().toLowerCase();
  if (v === "auto") {
    if (process.env.RENDER) return "cloudflare";
    if (process.env.FLY_APP_NAME) return "fly";
    if (process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID) return "xff";
    return "none";
  }
  if (v === "true" || v === "1") return "xff";
  return ["cloudflare", "fly", "xff", "none"].includes(v) ? v : "none";
})();

function clientIp(req) {
  const sock = String(req.socket?.remoteAddress || "?");
  const header = (name) => { const v = req.headers[name]; return typeof v === "string" ? v.trim().slice(0, 64) : ""; };
  const rightmostXff = () => {
    const hops = String(req.headers["x-forwarded-for"] || "").split(",").map((x) => x.trim()).filter(Boolean);
    return hops.length ? hops[hops.length - 1].slice(0, 64) : "";
  };
  if (TRUST_PROXY === "cloudflare") return header("cf-connecting-ip") || rightmostXff() || sock;
  if (TRUST_PROXY === "fly") return header("fly-client-ip") || rightmostXff() || sock;
  if (TRUST_PROXY === "xff") return rightmostXff() || sock;
  return sock;
}

function clientCountry(req) {
  if (TRUST_PROXY !== "cloudflare") return "";
  const c = String(req.headers["cf-ipcountry"] || "").toUpperCase();
  return /^[A-Z]{2}$/.test(c) && c !== "XX" && c !== "T1" ? c : "";
}

/** A request URL that can't crash the process (malformed targets throw). */
function parseUrl(req) {
  try { return new URL(req.url || "/", "http://localhost"); } catch { return null; }
}

/** Fixed-window limiter: `ok(key)` is false once `max` hits land within `windowMs`. */
function limiter(max, windowMs = 60_000) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (now > h.reset) hits.delete(k); }, windowMs).unref?.();
  return {
    ok(key) {
      const now = Date.now();
      const h = hits.get(key);
      if (!h || now > h.reset) { hits.set(key, { n: 1, reset: now + windowMs }); return true; }
      h.n++;
      return h.n <= max;
    },
    count(key) { const h = hits.get(key); return h && Date.now() <= h.reset ? h.n : 0; },
  };
}

function safeEqual(a, b) {
  const x = createHash("sha256").update(String(a)).digest();
  const y = createHash("sha256").update(String(b)).digest();
  return timingSafeEqual(x, y);
}

/** Read a small request body; replies 413 and drops the connection when it's too big. */
function readBody(req, res, max, cb) {
  let body = "";
  let done = false;
  req.on("data", (c) => {
    if (done) return;
    body += c;
    if (body.length > max) {
      done = true;
      res.writeHead(413, { "content-type": "text/plain; charset=utf-8", connection: "close", "access-control-allow-origin": "*" });
      res.end("too large", () => req.destroy());
    }
  });
  req.on("end", () => { if (!done) { done = true; cb(body); } });
  req.on("error", () => { done = true; });
}

/** Debounced async JSON save (never blocks the event loop on a big write). */
function jsonSaver(file, label) {
  let saving = false;
  return async (data) => {
    if (saving) return false;
    saving = true;
    try {
      await mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify(data()));
      await rename(tmp, file);
      return true;
    } catch (e) {
      console.warn(`[race-server] ${label} save failed:`, e?.message);
      return false;
    } finally {
      saving = false;
    }
  };
}

// ── Usage analytics ──────────────────────────────────────────────────
const STATS_TOKEN = (process.env.STATS_TOKEN || "").trim();
const stats = createStats({ file: process.env.STATS_FILE || "./data/stats.json" });
setInterval(() => { void stats.flush(); }, 30_000).unref?.();
const visitRate = limiter(30);
const statsAuthFails = limiter(10);

// ── Arena leaderboard ────────────────────────────────────────────────
// GET  /lb?arena=<0..6>&limit=50  → { arena, total, players:[{pid,name,color,style,trophies,played,wins,bestWpm}] }
// POST /lb  {clientId,name,color,style}  → { ok, pid, listed, trophies?, played?, wins?, bestWpm? }
// Players are keyed by pid = sha256(clientId)[0:16]; the clientId itself is
// a private key that never leaves the server, so nobody can overwrite
// someone else's entry from the public list.
// Ranked results are recorded HERE, by the referee, when a server-run bout
// ends (online 1v1 or the server's arena CPU). Self-reported careers are no
// longer trusted: POST /lb only updates a listed player's name/colour/style.
// Persisted as JSON at LEADERBOARD_FILE (default ./data/leaderboard.json).
const ARENA_MINS = [0, 150, 400, 750, 1200, 1800, 2600];
// Mirrors ARENA_CPU in src/arena/game/rules.ts (index = arena id).
const ARENA_CPU = [
  { wpm: 30, accuracy: 0.9 }, { wpm: 40, accuracy: 0.92 }, { wpm: 50, accuracy: 0.935 }, { wpm: 60, accuracy: 0.945 },
  { wpm: 72, accuracy: 0.955 }, { wpm: 85, accuracy: 0.965 }, { wpm: 100, accuracy: 0.975 },
];
const LB_FILE = process.env.LEADERBOARD_FILE || "./data/leaderboard.json";
const LB_MAX = 50_000;
const LB_RATE = 30; // requests / minute / IP
const LB_SEED_MAX = 1800; // a self-reported career only picks CPU difficulty, capped here
const lbCache = new Map(); // "arena:limit" -> { at, body }
const lb = new Map(); // pid -> entry
const lbRate = limiter(LB_RATE);
let lbDirty = false;

try {
  const saved = JSON.parse(readFileSync(LB_FILE, "utf8"));
  if (Array.isArray(saved)) for (const e of saved) if (e && typeof e.pid === "string") lb.set(e.pid, e);
} catch { /* first run */ }

const saveLb = jsonSaver(LB_FILE, "leaderboard");
setInterval(async () => {
  if (!lbDirty) return;
  lbDirty = false;
  if (!(await saveLb(() => [...lb.values()]))) lbDirty = true;
}, 5000).unref?.();

const pidOf = (clientId) => createHash("sha256").update(clientId).digest("hex").slice(0, 16);

function arenaIdFor(trophies) {
  let id = 0;
  for (let i = 0; i < ARENA_MINS.length; i++) if (trophies >= ARENA_MINS[i]) id = i;
  return id;
}

function arenaRange(id) {
  const lo = ARENA_MINS[id] ?? 0;
  const hi = ARENA_MINS[id + 1] ?? Infinity;
  return [lo, hi];
}

/** Mirrors trophyDelta in src/arena/game/rules.ts. */
function trophyDelta(outcome, ko) {
  if (outcome === "win") return 30 + (ko ? 6 : 0);
  if (outcome === "draw") return 4;
  return -18;
}

/**
 * Make space for a new entry. Established players are protected: the
 * entry evicted is the one with the fewest bouts, then fewest trophies,
 * then the longest idle — never simply the oldest.
 */
function lbMakeRoom() {
  if (lb.size < LB_MAX) return;
  let victim = null;
  for (const e of lb.values()) {
    if (!victim || e.played < victim.played || (e.played === victim.played && (e.trophies < victim.trophies || (e.trophies === victim.trophies && e.updatedAt < victim.updatedAt)))) victim = e;
  }
  if (victim) lb.delete(victim.pid);
}

/** Record one refereed ranked result for a player. */
function lbRecord(p, outcome, ko, wpm) {
  if (!p.pid) return;
  const now = Date.now();
  let e = lb.get(p.pid);
  if (!e) {
    lbMakeRoom();
    e = { pid: p.pid, name: p.profile.name, color: p.profile.color, style: p.profile.style, trophies: 0, played: 0, wins: 0, bestWpm: 0, updatedAt: now, grownAt: now };
    lb.set(p.pid, e);
  }
  e.name = p.profile.name; e.color = p.profile.color; e.style = p.profile.style;
  e.played += 1;
  if (outcome === "win") e.wins += 1;
  e.trophies = Math.max(0, e.trophies + trophyDelta(outcome, ko));
  e.bestWpm = Math.max(e.bestWpm || 0, Math.max(0, Math.min(ARENA_MAX_WPM, Math.round(wpm || 0))));
  e.updatedAt = now;
  e.grownAt = now;
  lbDirty = true;
  lbCache.clear();
}

function lbJson(res, code, body) {
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
  });
  res.end(code === 204 ? undefined : JSON.stringify(body));
}

function handleLeaderboard(req, res, url) {
  if (req.method === "OPTIONS") { lbJson(res, 204, {}); return; }
  if (!lbRate.ok(clientIp(req))) { lbJson(res, 429, { error: "slow down" }); return; }
  if (req.method === "GET") {
    const id = Math.max(0, Math.min(ARENA_MINS.length - 1, Number(url.searchParams.get("arena")) | 0));
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit")) || 50));
    const key = `${id}:${limit}`;
    const hit = lbCache.get(key);
    if (hit && Date.now() - hit.at < 3000) { lbJson(res, 200, hit.body); return; }
    const [lo, hi] = arenaRange(id);
    const inArena = [...lb.values()].filter((e) => e.trophies >= lo && e.trophies < hi);
    inArena.sort((a, b) => b.trophies - a.trophies || b.wins - a.wins || a.updatedAt - b.updatedAt);
    const players = inArena.slice(0, limit).map(({ pid, name, color, style, trophies, played, wins, bestWpm }) => ({ pid, name, color, style, trophies, played, wins, bestWpm }));
    const body = { arena: id, total: inArena.length, players };
    lbCache.set(key, { at: Date.now(), body });
    lbJson(res, 200, body);
    return;
  }
  if (req.method === "POST") {
    readBody(req, res, 2048, (body) => {
      let m;
      try { m = JSON.parse(body); } catch { lbJson(res, 400, { error: "bad json" }); return; }
      const clientId = cleanStr(m?.clientId, 64);
      if (clientId.length < 8) { lbJson(res, 400, { error: "bad id" }); return; }
      const pid = pidOf(clientId);
      const e = lb.get(pid);
      if (!e) { lbJson(res, 200, { ok: true, pid, listed: false }); return; }
      // Cosmetics only: the referee owns trophies / played / wins / bestWpm.
      const prof = arenaProfile(m);
      if (e.name !== prof.name || e.color !== prof.color || e.style !== prof.style) {
        e.name = prof.name; e.color = prof.color; e.style = prof.style;
        lbDirty = true;
        lbCache.clear();
      }
      lbJson(res, 200, { ok: true, pid, listed: true, trophies: e.trophies, played: e.played, wins: e.wins, bestWpm: e.bestWpm });
    });
    return;
  }
  lbJson(res, 405, { error: "method" });
}

const PORT = Number(process.env.PORT || 8787);
const MAX_CONNECTIONS = Math.max(1, Number(process.env.RACE_MAX_CONNECTIONS || 5000));
const MAX_CONN_PER_IP = Math.max(1, Number(process.env.RACE_MAX_CONN_PER_IP || 12));
const MAX_MSGS_PER_SEC = 40; // per connection; well above any honest client
// Optional comma-separated list, e.g. "https://typecheckin.vercel.app,http://localhost:5173".
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "").split(",").map((o) => o.trim()).filter(Boolean);
const connsByIp = new Map(); // ip -> count
const MAX_ROOMS = Math.max(1, Number(process.env.RACE_MAX_ROOMS || 10000));
const PROTO_V = 1;
const MAX_NAME = 24;
const MAX_WPM = 300;
const RACE_MAX_CPS = (MAX_WPM * 5) / 60; // fastest plausible typing, chars per second
const RACE_MAX_WORDS = 400;
const MIN_MSG_GAP = 80; // ms per-client rate limit on progress
const ROOM_TTL_MS = 4 * 60 * 60 * 1000;
const HEARTBEAT_MS = 15_000;
const START_DELAY_MS = 3200;
// Private-room passcode guessing: per IP+room and per IP, per 10 minutes.
const PASS_FAILS_PER_ROOM = 5;
const PASS_FAILS_PER_IP = 20;
const passFailRoom = limiter(PASS_FAILS_PER_ROOM, 10 * 60_000);
const passFailIp = limiter(PASS_FAILS_PER_IP, 10 * 60_000);

const rooms = new Map(); // CODE -> room

// ── KeyKO: 1v1 matchmaking + fight referee ─────────────────
// Protocol (JSON):
//   c->s {t:"mm.queue", v:1, clientId, profile:{name,color,style,catchphrase}, stats:{played,wins,trophies,bestWpm}, sport, room?}
//   c->s {t:"mm.cpu"}   (ranked search: nobody came, fight the server's arena CPU)
//   c->s {t:"mm.cancel"} | {t:"f.state", s:{dealt,self,combo,wpm,acc,act,heavy,seq}} | {t:"f.skip"} | {t:"bye"}
//   s->c {t:"mm.queued"} | {t:"mm.matched", opponent, words, sport, startsIn}
//   s->c {t:"f.opp", s} | {t:"f.over", winner:"you"|"opp"|"draw", reason:"ko"|"time"|"forfeit"}
// Health is derived from cumulative counters: hp(A) = 100 − dealt(B) − self(A).
// The server is the referee: it picks the words, caps damage to what the
// fastest plausible typist could deal on THOSE words in the time elapsed,
// runs ranked CPU opponents itself and declares (and records) the result.
const ARENA_MAX_HP = 100;
const ARENA_ROUND_MS = 99_000;
const ARENA_PRE_FIGHT_MS = 7_500;
const ARENA_SKIP_TO_MS = 3_600; // client 3-2-1 countdown after skipping a CPU intro
const ARENA_MAX_WPM = 250; // sustained ceiling for the damage cap (world-class)
const ARENA_MAX_CPS = (ARENA_MAX_WPM * 5) / 60;
const ARENA_CAP_GRACE_S = 1; // latency + timer jitter allowance
const ARENA_FIGHT_WORDS = 240;
const ARENA_ACTS = new Set(["jab", "cross", "hook", "kick", "uppercut", "special", "miss"]);
const mmQueue = []; // connection states waiting for an opponent
const MM_QUEUE_MAX = 5000;
// Venue only: every sport uses the same damage rules (src/arena/game/rules.ts).
const ARENA_SPORTS = new Set(["boxing", "kungfu", "fencing", "archery"]);
const activeFights = new Set();
let fightSeq = 0;

function arenaProfile(p) {
  const o = p && typeof p === "object" ? p : {};
  const color = /^#[0-9a-f]{6}$/i.test(String(o.color)) ? String(o.color) : "#e63946";
  const style = TT_STYLES.includes(o.style) ? o.style : "brawler";
  return { name: sanitizeName(o.name).slice(0, 18), color, style, catchphrase: cleanStr(o.catchphrase, 48).replace(/\p{Cc}/gu, "") };
}

function arenaStats(s) {
  const o = s && typeof s === "object" ? s : {};
  const n = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(1e7, Math.round(v))) : 0);
  return { played: n(o.played), wins: n(o.wins), trophies: n(o.trophies), bestWpm: Math.min(MAX_WPM, n(o.bestWpm)) };
}

/** Stats shown to opponents / used for pairing: the server's record when there is one. */
function publicStatsFor(pid, reported) {
  const e = pid ? lb.get(pid) : null;
  if (e) return { played: e.played, wins: e.wins, trophies: e.trophies, bestWpm: e.bestWpm };
  return { ...reported, trophies: Math.min(reported.trophies, LB_SEED_MAX) };
}

/** A fresh fight word list chosen by the server (no back-to-back repeats). */
function serverFightWords(n = ARENA_FIGHT_WORDS) {
  const out = [];
  let prev = "";
  while (out.length < n) {
    const w = FIGHT_WORDS[Math.floor(Math.random() * FIGHT_WORDS.length)];
    if (w !== prev) out.push(w);
    prev = w;
  }
  return out;
}

/**
 * Best-case damage curve for a word list: after typing `chars[k]`
 * characters (k clean words + spaces, perfect combo) a fighter can have
 * dealt at most `dmg[k]`. Mirrors wordAttack in src/arena/game/rules.ts.
 */
function damageBound(words) {
  const N = 1400; // covers 99 s at ARENA_MAX_WPM even on 1-letter words
  const chars = new Float64Array(N + 1);
  const dmg = new Float64Array(N + 1);
  for (let k = 0; k < N; k++) {
    const w = words[k % words.length];
    const base = 1 + 0.35 * Math.min(12, w.length);
    const combo = k + 1;
    const d = combo % 10 === 0 ? r1(base * 2.5) : combo >= 5 ? r1(base * 1.5) : r1(base);
    chars[k + 1] = chars[k] + w.length + 1;
    dmg[k + 1] = r1(dmg[k] + d);
  }
  return { chars, dmg };
}

/** Most damage a fighter could plausibly have dealt `sinceStartMs` into the bout. */
function dealtCap(bound, sinceStartMs) {
  const allowed = (Math.max(0, sinceStartMs) / 1000 + ARENA_CAP_GRACE_S) * ARENA_MAX_CPS;
  let lo = 0, hi = bound.chars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bound.chars[mid] <= allowed) lo = mid; else hi = mid - 1;
  }
  // Small slack: skipping a word with a typo can reshuffle combos a little.
  return r1(bound.dmg[lo] * 1.1 + 2);
}

function mmDequeue(st) {
  const i = mmQueue.indexOf(st);
  if (i >= 0) mmQueue.splice(i, 1);
}

function fightHp(f, who) {
  const other = who === 0 ? 1 : 0;
  return ARENA_MAX_HP - f.state[other].dealt - f.state[who].self;
}

function fightEnd(f, winnerIdx, reason) {
  if (f.over) return;
  f.over = true;
  clearTimeout(f.timer);
  if (f.cpu) clearInterval(f.cpu.tick);
  activeFights.delete(f);
  // Walking away from a CPU before the bell (e.g. the client gave up waiting
  // for this server's reply and fought locally) isn't a ranked result.
  const record = f.ranked && !(f.cpu && reason === "forfeit" && Date.now() < f.startsAt);
  f.players.forEach((p, i) => {
    if (p.ws) send(p.ws, { t: "f.over", winner: winnerIdx == null ? "draw" : winnerIdx === i ? "you" : "opp", reason });
    if (p.fight === f) p.fight = null;
    if (record && !p.isCpu) {
      const outcome = winnerIdx == null ? "draw" : winnerIdx === i ? "win" : "loss";
      lbRecord(p, outcome, reason === "ko", f.wpm[i]);
    }
  });
}

function fightDecide(f) {
  const a = fightHp(f, 0), b = fightHp(f, 1);
  fightEnd(f, Math.abs(a - b) < 0.05 ? null : a > b ? 0 : 1, "time");
}

function fightCheckKo(f, side) {
  const other = side === 0 ? 1 : 0;
  if (fightHp(f, other) <= 0) fightEnd(f, side, "ko");
  else if (fightHp(f, side) <= 0) fightEnd(f, other, "ko");
}

function mmTryPair() {
  // Drop anyone whose socket already went away.
  for (let k = mmQueue.length - 1; k >= 0; k--) if (mmQueue[k].ws.readyState !== 1) mmQueue.splice(k, 1);
  // Oldest first: pair each waiting player with the closest trophy count
  // among later arrivals in the same lobby (public, or the same duel code).
  for (let i = 0; i < mmQueue.length; i++) {
    const a = mmQueue[i];
    let bestJ = -1;
    for (let j = i + 1; j < mmQueue.length; j++) {
      const c = mmQueue[j];
      if (c.room !== a.room) continue;
      // The same player in two tabs can't farm trophies off themselves.
      if (a.pid && c.pid === a.pid) continue;
      if (bestJ < 0 || Math.abs(c.stats.trophies - a.stats.trophies) < Math.abs(mmQueue[bestJ].stats.trophies - a.stats.trophies)) bestJ = j;
    }
    if (bestJ < 0) continue;
    const b = mmQueue[bestJ];
    mmQueue.splice(bestJ, 1);
    mmQueue.splice(i, 1);
    i--;
    startArenaFight(a, b);
  }
}

function newFight(players, words, startsIn, ranked) {
  const f = {
    id: ++fightSeq,
    players,
    state: [{ dealt: 0, self: 0, seq: 0 }, { dealt: 0, self: 0, seq: 0 }],
    wpm: [0, 0],
    words,
    bound: damageBound(words),
    startsAt: Date.now() + startsIn,
    ranked,
    over: false,
    timer: null,
    cpu: null,
  };
  f.timer = setTimeout(() => fightDecide(f), startsIn + ARENA_ROUND_MS + 1200);
  players.forEach((p, i) => { p.fight = f; p.idx = i; });
  activeFights.add(f);
  return f;
}

function startArenaFight(a, b) {
  const ranked = !a.room;
  const words = serverFightWords();
  newFight([a, b], words, ARENA_PRE_FIGHT_MS, ranked);
  stats.count(ranked ? "rankedHuman" : "duels");
  // The venue sport is the longest-waiting player's choice.
  const sport = a.sport || "boxing";
  send(a.ws, { t: "mm.matched", opponent: { ...b.profile, stats: b.stats }, words, sport, startsIn: ARENA_PRE_FIGHT_MS });
  send(b.ws, { t: "mm.matched", opponent: { ...a.profile, stats: a.stats }, words, sport, startsIn: ARENA_PRE_FIGHT_MS });
}

/**
 * Ranked fallback: one of the arena's CPU house fighters, run here so the
 * result is refereed like any other ranked bout. Its strength follows the
 * higher of the server's record and the player's own (capped) claim, so
 * nobody can talk their way into an easier CPU.
 */
function startCpuFight(st) {
  const seeded = Math.min(st.reported?.trophies ?? 0, LB_SEED_MAX);
  const trophies = Math.max(st.stats.trophies, seeded);
  const arena = arenaIdFor(trophies);
  const strength = ARENA_CPU[arena];
  const house = Math.floor(Math.random() * 8); // index into houseFighters(arena) on the client
  const style = TT_STYLES[house % TT_STYLES.length];
  const wpm = Math.max(18, Math.round((strength.wpm + (Math.random() - 0.5) * 10) * (0.9 + Math.random() * 0.1)));
  const cpu = {
    ws: null, isCpu: true, pid: null, fight: null, idx: 1,
    profile: { name: TT_BOT_NAMES[Math.floor(Math.random() * TT_BOT_NAMES.length)], color: TT_COLORS[house % TT_COLORS.length], style, catchphrase: "Beep boop. Prepare to be punched." },
    stats: { played: 0, wins: 0, trophies: ARENA_MINS[arena], bestWpm: strength.wpm },
  };
  const words = serverFightWords();
  const f = newFight([st, cpu], words, ARENA_PRE_FIGHT_MS, true);
  f.cpu = { wpm, acc: strength.accuracy, style, bot: ttBot(words, wpm, strength.accuracy, style, f.startsAt), tick: null };
  f.cpu.tick = setInterval(() => cpuTick(f), 50);
  stats.count("rankedCpu");
  send(st.ws, {
    t: "mm.matched",
    opponent: { ...cpu.profile, stats: cpu.stats, cpu: { arena, house, wpm, acc: strength.accuracy } },
    words, sport: st.sport || "boxing", startsIn: ARENA_PRE_FIGHT_MS,
  });
}

function cpuTick(f) {
  if (f.over) return;
  const s = f.cpu.bot.tick(Date.now());
  if (!s) return;
  const cur = f.state[1];
  cur.dealt = Math.max(cur.dealt, s.dealt);
  cur.self = Math.max(cur.self, s.self);
  cur.seq++;
  send(f.players[0].ws, { t: "f.opp", s: { ...s, dealt: cur.dealt, self: cur.self, seq: cur.seq } });
  fightCheckKo(f, 1);
}

/** Returns true when the message belonged to the arena protocol. */
function handleArena(ws, m, st) {
  if (handleTagTeam(ws, m, st)) return true;
  if (m.t === "mm.queue") {
    if (st.team) return true;
    if (m.v !== PROTO_V) {
      send(ws, { t: "reject", reason: "Outdated app — refresh to update" });
      return true;
    }
    if (st.fight || mmQueue.includes(st)) return true;
    if (mmQueue.length >= MM_QUEUE_MAX) { send(ws, { t: "reject", reason: "Matchmaking is busy — try again shortly" }); return true; }
    // Fight words are chosen by the server; any `words` the client sends are ignored.
    st.sport = ARENA_SPORTS.has(m.sport) ? m.sport : "boxing";
    // Private duel: only players sharing the same code are paired.
    const room = typeof m.room === "string" ? m.room.toUpperCase() : "";
    st.room = /^[A-Z0-9]{4,8}$/.test(room) ? room : "";
    const clientId = cleanStr(m.clientId, 64);
    st.pid = clientId.length >= 8 ? pidOf(clientId) : null;
    st.ws = ws;
    st.profile = arenaProfile(m.profile);
    st.reported = arenaStats(m.stats);
    st.stats = publicStatsFor(st.pid, st.reported);
    st.arena = true;
    if (st.pid) stats.arenaPlayer(st.pid);
    mmQueue.push(st);
    send(ws, { t: "mm.queued" });
    mmTryPair();
    return true;
  }
  if (m.t === "mm.cpu") {
    // Only a ranked search can fall back to a CPU (duels wait for the friend).
    if (!mmQueue.includes(st) || st.room || st.fight) return true;
    mmDequeue(st);
    startCpuFight(st);
    return true;
  }
  if (m.t === "mm.cancel") {
    mmDequeue(st);
    return true;
  }
  if (m.t === "f.skip") {
    // Skip a CPU bout's intro: the bell rings after the 3-2-1. The server's
    // start sits slightly earlier than the client's, never later.
    const f = st.fight;
    const now = Date.now();
    if (f && f.cpu && !f.over && now < f.startsAt - ARENA_SKIP_TO_MS) {
      f.startsAt = now + ARENA_SKIP_TO_MS - 500;
      f.cpu.bot = ttBot(f.words, f.cpu.wpm, f.cpu.acc, f.cpu.style, f.startsAt);
      clearTimeout(f.timer);
      f.timer = setTimeout(() => fightDecide(f), f.startsAt - now + ARENA_ROUND_MS + 1200);
    }
    return true;
  }
  if (m.t === "f.state") {
    const f = st.fight;
    if (!f || f.over) return true;
    const now = Date.now();
    // Clients start after us (they add our startsIn to the moment they hear
    // it), so anything earlier is not a real typing update.
    if (now < f.startsAt) return true;
    const s = m.s && typeof m.s === "object" ? m.s : {};
    const cur = f.state[st.idx];
    const num = (v) => (Number.isFinite(v) ? v : 0);
    cur.dealt = Math.min(dealtCap(f.bound, now - f.startsAt), Math.max(cur.dealt, num(s.dealt)));
    cur.self = Math.min(ARENA_MAX_HP * 2, Math.max(cur.self, num(s.self)));
    cur.seq++;
    f.wpm[st.idx] = Math.max(0, Math.min(ARENA_MAX_WPM, num(s.wpm)));
    const other = f.players[st.idx === 0 ? 1 : 0];
    if (other.ws) {
      send(other.ws, {
        t: "f.opp",
        s: {
          dealt: cur.dealt, self: cur.self, seq: cur.seq,
          combo: Math.max(0, Math.min(9999, Math.round(num(s.combo)))),
          wpm: Math.round(f.wpm[st.idx]),
          acc: Math.max(0, Math.min(100, num(s.acc))),
          act: ARENA_ACTS.has(s.act) ? s.act : null,
          heavy: s.heavy === true,
        },
      });
    }
    fightCheckKo(f, st.idx);
    return true;
  }
  if (m.t === "bye" && st.arena) {
    arenaClose(st);
    try { ws.close(); } catch {}
    return true;
  }
  if (m.t === "ping" && st.arena) {
    send(ws, { t: "pong", now: m.now });
    return true;
  }
  return false;
}

function arenaClose(st) {
  mmDequeue(st);
  const f = st.fight;
  if (f && !f.over) fightEnd(f, st.idx === 0 ? 1 : 0, "forfeit");
  ttLeave(st);
}

// ── KeyKO: Tag Team (2v2) rooms ────────────────────────────
// Two corners of two. Bout 1 = each corner's first fighter, bout 2 = the
// second pair; the partner waits at ringside and everyone in the room
// gets both fighters' snapshots live. Most bouts won takes the match;
// 1–1 goes to total damage dealt. Empty slots can be filled with CPUs that
// the server simulates (same damage rules as src/arena/game/rules.ts), and
// a player who leaves mid-match is replaced by a CPU so the match finishes.
// Protocol (JSON):
//   c->s {t:"tt.create", v, code, profile, stats, sport} | {t:"tt.join", v, code, profile, stats}
//   c->s {t:"tt.switch"} | {t:"tt.swap", team} | {t:"tt.cpu", team, tier} | {t:"tt.kick", id}
//   c->s {t:"tt.sport", sport} | {t:"tt.start"} | {t:"tt.state", s} | {t:"tt.forfeit"} | {t:"bye"}
//   s->c {t:"tt.room", code, you, host, phase, sport, teams:[[m|null,m|null],[…]], results}
//   s->c {t:"tt.bout", bout, fighters:[id,id], words, startsIn}
//   s->c {t:"tt.f", bout, side, s} | {t:"tt.boutOver", bout, winner, reason, hp, dealt, match?}
const TT_MAX_ROOMS = Math.max(1, Number(process.env.TT_MAX_ROOMS || 2000));
const TT_ROOM_TTL_MS = 3 * 60 * 60 * 1000;
const TT_FIRST_MS = 6500; // bout intro + 3-2-1 before bout 1
const TT_GAP_MS = 6500; // the K.O. + bout result card between bouts
const TT_NEXT_MS = 6500; // intro + 3-2-1 before bout 2
const TT_MATCH_WORDS = 300; // bout 2 starts 120 words in
const TT_TIERS = {
  rookie: { wpm: 28, acc: 0.9 },
  brawler: { wpm: 45, acc: 0.93 },
  veteran: { wpm: 62, acc: 0.95 },
  champion: { wpm: 82, acc: 0.965 },
  legend: { wpm: 105, acc: 0.975 },
};
const ttTier = (id) => (typeof id === "string" && Object.hasOwn(TT_TIERS, id) ? TT_TIERS[id] : TT_TIERS.brawler);
const TT_BOT_NAMES = [
  "Inkblot", "Scribbles", "Doodlebug", "Smudge", "Eraser Ed", "Graphite Gus", "Margin Max", "Crosshatch",
  "Pencil Pete", "Squiggle", "Blotto", "Sketchy Sam", "Lefty Lines", "Charcoal", "Stickler", "Nib", "Quill", "Tracer",
];
const TT_COLORS = ["#e63946", "#1d4ed8", "#15803d", "#ea580c", "#7e22ce", "#1f2937"];
// Same order as FIGHT_STYLES in src/arena/game/rules.ts (house fighters index into it).
const TT_STYLES = ["boxer", "kicker", "brawler", "ninja", "heavy"];
const teamRooms = new Map(); // CODE -> room
let ttSeq = 0;

// Damage rules mirrored from src/arena/game/rules.ts (wordAttack) for server CPUs.
const r1 = (n) => Math.round(n * 10) / 10;
const TT_HEAVY = { boxer: ["uppercut", "hook", "uppercut"], kicker: ["kick", "kick", "uppercut"], brawler: ["kick", "uppercut", "hook"], ninja: ["kick", "hook", "kick", "uppercut"], heavy: ["hook", "uppercut", "hook"] };
const TT_LIGHT = { boxer: ["jab", "cross", "jab", "hook"], kicker: ["jab", "kick", "cross"], brawler: ["jab", "cross", "hook", "kick"], ninja: ["jab", "jab", "kick", "cross", "jab", "kick"], heavy: ["cross", "hook", "cross", "uppercut"] };
function ttAttack(word, combo, style, n) {
  const base = 1 + 0.35 * Math.min(12, word.length);
  if (combo > 0 && combo % 10 === 0) return { kind: "special", dmg: r1(base * 2.5), heavy: true };
  if (combo >= 5) { const l = TT_HEAVY[style]; return { kind: l[n % l.length], dmg: r1(base * 1.5), heavy: true }; }
  const l = TT_LIGHT[style];
  return { kind: l[n % l.length], dmg: r1(base), heavy: false };
}

/** A CPU typist (mirrors BotTypist in src/arena/game/fight.ts). tick() returns a snapshot when a word lands. */
function ttBot(words, wpm, acc, style, startsAt) {
  const snap = { dealt: 0, self: 0, combo: 0, wpm: 0, acc: 100, act: null, heavy: false };
  let idx = 0, hits = 0, dirty = false, correct = 0, keys = 0, wrong = 0;
  let nextAt = startsAt + 450 + Math.random() * 500; // reaction time
  const wordTime = (w) => (((w.length + 1) * 60000) / (wpm * 5)) * (0.72 + Math.random() * 0.6);
  const emit = (now) => {
    const min = Math.max(4 / 60, (now - startsAt) / 60000);
    snap.wpm = Math.round(correct / 5 / min);
    snap.acc = keys ? Math.round(((keys - wrong) / keys) * 1000) / 10 : 100;
    return { ...snap };
  };
  return {
    tick(now) {
      if (now < nextAt) return null;
      const word = words[idx++ % words.length];
      const typo = Math.random() < 1 - Math.pow(acc, word.length + 1);
      let extra = 0;
      keys += word.length + 1;
      if (typo) {
        wrong++;
        dirty = true;
        if (Math.random() < 0.6) { extra = 250 + Math.random() * 300; keys += 2; } // noticed and fixed it
        else {
          snap.combo = 0; snap.self = r1(snap.self + 3); snap.act = "miss"; snap.heavy = false; dirty = false;
          nextAt = now + wordTime(word) + 200;
          return emit(now);
        }
      }
      if (dirty) snap.combo = 0;
      snap.combo++;
      dirty = false;
      correct += word.length + 1;
      const a = ttAttack(word, snap.combo, style, hits++);
      snap.dealt = r1(snap.dealt + a.dmg); snap.act = a.kind; snap.heavy = a.heavy;
      nextAt = now + wordTime(word) + extra;
      return emit(now);
    },
  };
}

function ttPublic(m) {
  return { id: m.id, ...m.profile, cpu: m.cpu, stats: m.stats };
}

function ttSendAll(room, msg, exceptWs) {
  const s = JSON.stringify(msg);
  for (const m of room.members.values()) {
    if (m.ws && m.ws !== exceptWs && m.ws.readyState === 1) { try { m.ws.send(s); } catch { /* drop */ } }
  }
}

function ttBroadcastRoom(room) {
  const teams = room.teams.map((t) => t.map((id) => (id ? ttPublic(room.members.get(id)) : null)));
  const base = { t: "tt.room", code: room.code, host: room.host, phase: room.phase, sport: room.sport, teams, results: room.results };
  for (const m of room.members.values()) if (m.ws) send(m.ws, { ...base, you: m.id });
}

function ttHumans(room) {
  return [...room.members.values()].filter((m) => m.ws);
}

function ttSlot(room, id) {
  for (let t = 0; t < 2; t++) for (let s = 0; s < 2; s++) if (room.teams[t][s] === id) return [t, s];
  return null;
}

function ttMakeCpu(room, tierId) {
  // Object.hasOwn: "toString" / "constructor" must not count as tiers.
  const tier = typeof tierId === "string" && Object.hasOwn(TT_TIERS, tierId) ? tierId : "brawler";
  const used = new Set([...room.members.values()].map((m) => m.profile.name));
  const free = TT_BOT_NAMES.filter((n) => !used.has(n));
  const name = (free.length ? free : TT_BOT_NAMES)[Math.floor(Math.random() * (free.length || TT_BOT_NAMES.length))];
  const m = {
    id: `c${++ttSeq}`, ws: null, cpu: tier,
    profile: {
      name, color: TT_COLORS[Math.floor(Math.random() * TT_COLORS.length)],
      style: TT_STYLES[Math.floor(Math.random() * TT_STYLES.length)], catchphrase: "Beep boop. Tag me in.",
    },
    stats: { played: 0, wins: 0, trophies: 0, bestWpm: TT_TIERS[tier].wpm },
  };
  room.members.set(m.id, m);
  return m;
}

function ttCloseRoom(room) {
  ttStopFight(room);
  clearTimeout(room.gapTimer);
  teamRooms.delete(room.code);
}

function ttStopFight(room) {
  const f = room.fight;
  if (!f) return;
  f.over = true;
  clearTimeout(f.timer);
  clearInterval(f.tick);
}

function ttHp(f, side) {
  return ARENA_MAX_HP - f.state[side ? 0 : 1].dealt - f.state[side].self;
}

function ttStartBout(room, idx, preMs) {
  const ids = [room.teams[0][idx], room.teams[1][idx]];
  if (!ids[0] || !ids[1]) { room.phase = "lobby"; ttBroadcastRoom(room); return; }
  const now = Date.now();
  // Bout 2 starts further into the word list so nobody retypes bout 1.
  const words = idx === 0 ? room.words : [...room.words.slice(120), ...room.words.slice(0, 120)];
  const f = {
    idx, ids, words, bound: damageBound(words), startsAt: now + preMs, over: false, timer: null, tick: null,
    state: [{ dealt: 0, self: 0, seq: 0 }, { dealt: 0, self: 0, seq: 0 }],
    bots: ids.map((id) => {
      const m = room.members.get(id);
      if (!m || m.ws) return null;
      const tier = ttTier(m.cpu);
      return ttBot(words, tier.wpm, tier.acc, m.profile.style, now + preMs);
    }),
  };
  f.timer = setTimeout(() => ttDecide(room, f), preMs + ARENA_ROUND_MS + 1200);
  if (f.bots.some(Boolean)) f.tick = setInterval(() => ttTickBots(room, f), 50);
  room.fight = f;
  ttSendAll(room, { t: "tt.bout", bout: idx, fighters: ids, words, startsIn: preMs });
}

function ttTickBots(room, f) {
  if (f.over) return;
  const now = Date.now();
  for (let side = 0; side < 2 && !f.over; side++) {
    const b = f.bots[side];
    const s = b && b.tick(now);
    if (!s) continue;
    const cur = f.state[side];
    cur.dealt = Math.max(cur.dealt, s.dealt);
    cur.self = Math.max(cur.self, s.self);
    cur.seq++;
    ttSendAll(room, { t: "tt.f", bout: f.idx, side, s: { ...s, dealt: cur.dealt, self: cur.self, seq: cur.seq } });
    ttCheckKo(room, f, side);
  }
}

function ttCheckKo(room, f, side) {
  const o = side ? 0 : 1;
  if (ttHp(f, o) <= 0) ttBoutEnd(room, f, side, "ko");
  else if (ttHp(f, side) <= 0) ttBoutEnd(room, f, o, "ko");
}

function ttDecide(room, f) {
  const a = ttHp(f, 0), b = ttHp(f, 1);
  ttBoutEnd(room, f, Math.abs(a - b) < 0.05 ? null : a > b ? 0 : 1, "time");
}

function ttBoutEnd(room, f, winner, reason) {
  if (f.over || room.fight !== f) return;
  f.over = true;
  clearTimeout(f.timer);
  clearInterval(f.tick);
  const res = {
    bout: f.idx, winner, reason,
    hp: [Math.max(0, r1(ttHp(f, 0))), Math.max(0, r1(ttHp(f, 1)))],
    dealt: [Math.min(ARENA_MAX_HP, f.state[0].dealt), Math.min(ARENA_MAX_HP, f.state[1].dealt)],
  };
  room.results.push(res);
  let match = null;
  if (f.idx >= 1) {
    const wins = [0, 0], dmg = [0, 0];
    for (const r of room.results) {
      if (r.winner != null) wins[r.winner]++;
      dmg[0] += r.dealt[0]; dmg[1] += r.dealt[1];
    }
    const w = wins[0] !== wins[1] ? (wins[0] > wins[1] ? 0 : 1) : Math.abs(dmg[0] - dmg[1]) < 0.05 ? null : dmg[0] > dmg[1] ? 0 : 1;
    match = { winner: w, wins, dmg: [r1(dmg[0]), r1(dmg[1])] };
    room.phase = "lobby";
    room.fight = null;
  }
  ttSendAll(room, { t: "tt.boutOver", ...res, match });
  ttBroadcastRoom(room);
  if (!match) {
    clearTimeout(room.gapTimer);
    room.gapTimer = setTimeout(() => {
      if (teamRooms.get(room.code) === room && room.phase === "match") ttStartBout(room, f.idx + 1, TT_NEXT_MS);
    }, TT_GAP_MS);
  }
}

/** A player left (socket closed or bye). */
function ttLeave(st) {
  const room = st.team;
  if (!room) return;
  st.team = null;
  const m = room.members.get(st.tid);
  if (!m || m.ws !== st.ws) return;
  if (room.phase === "lobby") {
    const at = ttSlot(room, m.id);
    if (at) room.teams[at[0]][at[1]] = null;
    room.members.delete(m.id);
  } else {
    // Mid-match: a CPU stand-in takes the slot so the match can finish.
    m.ws = null;
    m.cpu = "brawler";
    const f = room.fight;
    const side = f ? f.ids.indexOf(m.id) : -1;
    if (f && !f.over && side >= 0) {
      if (Date.now() < f.startsAt) f.bots[side] = ttBot(f.words, 45, 0.93, m.profile.style, f.startsAt);
      else ttBoutEnd(room, f, side ? 0 : 1, "forfeit");
    }
  }
  const humans = ttHumans(room);
  if (!humans.length) { ttCloseRoom(room); return; }
  if (room.host === m.id) room.host = humans[0].id;
  if (room.fight?.bots.some(Boolean) && !room.fight.tick && !room.fight.over) {
    const f = room.fight;
    f.tick = setInterval(() => ttTickBots(room, f), 50);
  }
  ttBroadcastRoom(room);
}

/** Returns true when the message belonged to the tag team protocol. */
function handleTagTeam(ws, m, st) {
  if (m.t === "tt.create" || m.t === "tt.join") {
    if (m.v !== PROTO_V) { send(ws, { t: "reject", reason: "Outdated app — refresh to update" }); return true; }
    if (st.team || st.fight || mmQueue.includes(st)) return true;
    const code = typeof m.code === "string" ? m.code.toUpperCase() : "";
    if (!/^[A-Z0-9]{4,8}$/.test(code)) { send(ws, { t: "reject", reason: "Bad room code" }); return true; }
    const clientId = cleanStr(m.clientId, 64);
    const pid = clientId.length >= 8 ? pidOf(clientId) : null;
    const me = {
      id: `p${++ttSeq}`, ws, cpu: null,
      profile: arenaProfile(m.profile), stats: publicStatsFor(pid, arenaStats(m.stats)),
    };
    let room = teamRooms.get(code);
    if (m.t === "tt.create") {
      if (room) { send(ws, { t: "reject", reason: "That room code is taken — try again" }); return true; }
      if (teamRooms.size >= TT_MAX_ROOMS) { send(ws, { t: "reject", reason: "The arena is busy — try again shortly" }); return true; }
      room = {
        code, host: me.id, members: new Map([[me.id, me]]), teams: [[me.id, null], [null, null]],
        phase: "lobby", sport: ARENA_SPORTS.has(m.sport) ? m.sport : "boxing", words: null,
        fight: null, results: [], createdAt: Date.now(), gapTimer: null,
      };
      teamRooms.set(code, room);
      stats.count("tagTeamRooms");
    } else {
      if (!room) { send(ws, { t: "reject", reason: "Team room not found — the host may have left" }); return true; }
      if (room.phase !== "lobby") { send(ws, { t: "reject", reason: "That tag team match has already started" }); return true; }
      // Prefer an empty slot on the smaller team; otherwise take a CPU's place.
      const count = (t) => room.teams[t].filter(Boolean).length;
      let at = null;
      for (const t of count(1) < count(0) ? [1, 0] : [0, 1]) {
        const s = room.teams[t].indexOf(null);
        if (s >= 0) { at = [t, s]; break; }
      }
      if (!at) {
        for (let t = 0; t < 2 && !at; t++) for (let s = 0; s < 2 && !at; s++) {
          const cur = room.members.get(room.teams[t][s]);
          if (cur && !cur.ws) { room.members.delete(cur.id); at = [t, s]; }
        }
      }
      if (!at) { send(ws, { t: "reject", reason: "That tag team room is full (4/4)" }); return true; }
      room.members.set(me.id, me);
      room.teams[at[0]][at[1]] = me.id;
    }
    if (pid) stats.arenaPlayer(pid);
    st.team = room;
    st.tid = me.id;
    st.ws = ws;
    st.arena = true;
    ttBroadcastRoom(room);
    return true;
  }
  if (!m.t.startsWith("tt.")) return false;
  const room = st.team;
  if (!room) return true;
  const me = room.members.get(st.tid);
  if (!me || me.ws !== ws) return true;
  const isHost = room.host === me.id;
  const lobby = room.phase === "lobby";
  const at = ttSlot(room, me.id);

  if (m.t === "tt.switch") {
    if (!lobby || !at) return true;
    const to = at[0] ? 0 : 1;
    let s = room.teams[to].indexOf(null);
    if (s < 0) s = room.teams[to].findIndex((id) => !room.members.get(id)?.ws); // trade places with a CPU
    if (s < 0) return true;
    const displaced = room.teams[to][s];
    room.teams[to][s] = me.id;
    room.teams[at[0]][at[1]] = displaced ?? null;
    ttBroadcastRoom(room);
  } else if (m.t === "tt.swap") {
    const t = m.team === 1 ? 1 : 0;
    if (!lobby || !(isHost || (at && at[0] === t))) return true;
    room.teams[t].reverse();
    ttBroadcastRoom(room);
  } else if (m.t === "tt.cpu") {
    const t = m.team === 1 ? 1 : 0;
    const s = room.teams[t].indexOf(null);
    if (!lobby || !isHost || s < 0) return true;
    room.teams[t][s] = ttMakeCpu(room, m.tier).id;
    ttBroadcastRoom(room);
  } else if (m.t === "tt.kick") {
    const target = room.members.get(String(m.id));
    if (!lobby || !isHost || !target || target.ws) return true; // only CPUs can be removed
    const where = ttSlot(room, target.id);
    if (where) room.teams[where[0]][where[1]] = null;
    room.members.delete(target.id);
    ttBroadcastRoom(room);
  } else if (m.t === "tt.sport") {
    if (!lobby || !isHost || !ARENA_SPORTS.has(m.sport)) return true;
    room.sport = m.sport;
    ttBroadcastRoom(room);
  } else if (m.t === "tt.start") {
    if (!lobby || !isHost || room.teams.some((t) => t.some((id) => !id))) return true;
    // The server picks the match's words (the host's `words`, if sent, are ignored).
    clearTimeout(room.gapTimer);
    room.words = serverFightWords(TT_MATCH_WORDS);
    room.results = [];
    room.phase = "match";
    stats.count("tagTeamMatches");
    ttBroadcastRoom(room);
    ttStartBout(room, 0, TT_FIRST_MS);
  } else if (m.t === "tt.state") {
    const f = room.fight;
    const side = f ? f.ids.indexOf(me.id) : -1;
    if (!f || f.over || side < 0) return true;
    const now = Date.now();
    if (now < f.startsAt) return true;
    const s = m.s && typeof m.s === "object" ? m.s : {};
    const cur = f.state[side];
    const num = (v) => (Number.isFinite(v) ? v : 0);
    cur.dealt = Math.min(dealtCap(f.bound, now - f.startsAt), Math.max(cur.dealt, num(s.dealt)));
    cur.self = Math.min(ARENA_MAX_HP * 2, Math.max(cur.self, num(s.self)));
    cur.seq++;
    ttSendAll(room, {
      t: "tt.f", bout: f.idx, side,
      s: {
        dealt: cur.dealt, self: cur.self, seq: cur.seq,
        combo: Math.max(0, Math.min(9999, Math.round(num(s.combo)))),
        wpm: Math.max(0, Math.min(ARENA_MAX_WPM, Math.round(num(s.wpm)))),
        acc: Math.max(0, Math.min(100, num(s.acc))),
        act: ARENA_ACTS.has(s.act) ? s.act : null,
        heavy: s.heavy === true,
      },
    }, ws);
    ttCheckKo(room, f, side);
  } else if (m.t === "tt.forfeit") {
    const f = room.fight;
    const side = f ? f.ids.indexOf(me.id) : -1;
    if (f && !f.over && side >= 0) ttBoutEnd(room, f, side ? 0 : 1, "forfeit");
  }
  return true;
}

setInterval(() => {
  const now = Date.now();
  for (const room of teamRooms.values()) {
    if (now - room.createdAt < TT_ROOM_TTL_MS) continue;
    for (const m of room.members.values()) if (m.ws) { try { m.ws.close(); } catch {} }
    ttCloseRoom(room);
  }
}, 60_000).unref?.();

function cleanStr(s, max) {
  return String(s ?? "").slice(0, max);
}

function sanitizeName(raw) {
  let out = "";
  for (const ch of String(raw ?? "")) {
    const c = ch.codePointAt(0) ?? 32;
    if (c >= 32 && c !== 127) out += ch;
    if (out.length >= MAX_NAME + 8) break;
  }
  return out.trim().slice(0, MAX_NAME) || "You";
}

function sanitizeMode(m) {
  const o = m && typeof m === "object" ? m : {};
  if (o.kind === "time") {
    const s = [15, 30, 60, 120].includes(o.seconds) ? o.seconds : 30;
    return { kind: "time", seconds: s };
  }
  const c = [10, 25, 50, 100].includes(o.count) ? o.count : 50;
  return { kind: "words", count: c };
}

function sanitizeWords(w) {
  if (!Array.isArray(w)) return null;
  const out = w.filter((x) => typeof x === "string" && x.length > 0).map((x) => x.slice(0, 40)).slice(0, RACE_MAX_WORDS);
  return out.length >= 5 ? out : null;
}

function sanitizeLimit(n) {
  return [2, 4, 8, 16, 32].includes(n) ? n : 8;
}

/** cum[k] = characters needed to type the first k words with their spaces. */
function prefixChars(words) {
  const cum = new Float64Array(words.length + 1);
  for (let i = 0; i < words.length; i++) cum[i + 1] = cum[i] + words[i].length + 1;
  return cum;
}

/** Most whole words a typist at MAX_WPM could have finished `sinceMs` after the start. */
function maxWordsTyped(room, sinceMs) {
  // +1 char: the last word of a words race finishes without a trailing space.
  const allowed = (Math.max(0, sinceMs) / 1000 + 1) * RACE_MAX_CPS + 1;
  let lo = 0, hi = room.words.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (room.cum[mid] <= allowed) lo = mid; else hi = mid - 1;
  }
  return lo;
}

function rosterOf(room) {
  return [...room.players.values()];
}

function send(ws, msg) {
  if (ws && ws.readyState === 1) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* drop */
    }
  }
}

function broadcast(room, msg, exceptId) {
  for (const [id, sock] of room.sockets) {
    if (id !== exceptId) send(sock, msg);
  }
}

function emitRoster(room) {
  const roster = rosterOf(room);
  broadcast(room, { t: "roster", players: roster });
  return roster;
}

function checkAllDone(room) {
  const list = rosterOf(room);
  if (list.length > 0 && list.every((p) => p.finished)) {
    broadcast(room, { t: "allDone" });
  }
}

function closeRoom(code) {
  rooms.delete(code);
}

function detachClient(room, code, clientId, notify = true) {
  room.players.delete(clientId);
  room.sockets.delete(clientId);
  room.lastMsgAt.delete(clientId);
  if (room.players.size === 0) {
    // Never leave a joinable room without a live host. A fresh host can create
    // a new room with this code after all participants have disconnected.
    closeRoom(code);
    return;
  }
  // Host migration: oldest remaining player becomes host.
  if (room.hostId === clientId) {
    const next = [...room.players.keys()][0];
    room.hostId = next;
    broadcast(room, { t: "hostMigrated", newHostId: next });
  }
  if (notify) emitRoster(room);
}

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.createdAt > ROOM_TTL_MS) {
      for (const [, sock] of room.sockets) {
        send(sock, { t: "hostLeft" });
        try {
          sock.close();
        } catch {}
      }
      closeRoom(code);
      continue;
    }
  }
}, 30_000).unref?.();

// ── Live numbers (health check + stats dashboard) ───────────────────
function liveSnapshot() {
  let racers = 0;
  for (const r of rooms.values()) racers += r.players.size;
  let fights = 0, cpuFights = 0;
  for (const f of activeFights) { if (f.cpu) cpuFights++; else fights++; }
  let teamPlayers = 0;
  for (const r of teamRooms.values()) teamPlayers += ttHumans(r).length;
  return {
    connections: wss.clients.size, raceRooms: rooms.size, racers, searching: mmQueue.length,
    fights, cpuFights, teamRooms: teamRooms.size, teamPlayers, leaderboardPlayers: lb.size,
  };
}

// ── Stats dashboard (/admin) + collection beacon (/v) ────────────────
let adminFiles = null;
try {
  adminFiles = {
    html: readFileSync(join(HERE, "admin", "index.html")),
    js: readFileSync(join(HERE, "admin", "admin.js")),
  };
} catch { /* dashboard files missing: /admin answers 404 */ }

const ADMIN_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function handleVisit(req, res) {
  const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "cache-control": "no-store" };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
  if (req.method !== "POST") { res.writeHead(405, cors); res.end(); return; }
  const ip = clientIp(req);
  if (!visitRate.ok(ip)) { res.writeHead(204, cors); res.end(); return; }
  readBody(req, res, 512, (body) => {
    let m = {};
    try { m = JSON.parse(body) || {}; } catch { /* count it anyway */ }
    const referrer = typeof m.r === "string" && /^[a-z0-9.-]{1,80}$/i.test(m.r) ? m.r.toLowerCase().replace(/^www\./, "") : "";
    stats.visit({
      ip, ua: String(req.headers["user-agent"] || "").slice(0, 300), country: clientCountry(req),
      route: typeof m.p === "string" ? m.p : "other", referrer, isNew: m.n === 1,
    });
    res.writeHead(204, cors);
    res.end();
  });
}

function handleStats(req, res) {
  const json = (code, body) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8", ...ADMIN_HEADERS }); res.end(JSON.stringify(body)); };
  if (!STATS_TOKEN) { json(404, { error: "stats disabled: set STATS_TOKEN on the relay" }); return; }
  const ip = clientIp(req);
  if (statsAuthFails.count(ip) >= 10) { json(429, { error: "too many attempts — wait a minute" }); return; }
  const auth = String(req.headers.authorization || "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token || !safeEqual(token, STATS_TOKEN)) { statsAuthFails.ok(ip); json(401, { error: "bad token" }); return; }
  json(200, stats.snapshot(liveSnapshot()));
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
const httpServer = createServer((req, res) => {
  const url = parseUrl(req);
  if (!url) {
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", connection: "close" });
    res.end("bad request");
    return;
  }
  const pathname = url.pathname;
  if (pathname === "/lb" || pathname.startsWith("/lb/")) {
    handleLeaderboard(req, res, url);
    return;
  }
  if (pathname === "/v") { handleVisit(req, res); return; }
  if (req.method === "GET" && pathname === "/stats") { handleStats(req, res); return; }
  if (req.method === "GET" && (pathname === "/admin" || pathname === "/admin/" || pathname === "/admin.js")) {
    if (!STATS_TOKEN || !adminFiles) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      res.end(STATS_TOKEN ? "dashboard files missing" : "dashboard disabled: set STATS_TOKEN on the relay");
      return;
    }
    const isJs = pathname === "/admin.js";
    res.writeHead(200, { "content-type": isJs ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8", ...ADMIN_HEADERS });
    res.end(isJs ? adminFiles.js : adminFiles.html);
    return;
  }
  if (req.method === "GET" && pathname === "/healthz") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ status: "ok", rooms: rooms.size, teamRooms: teamRooms.size, connections: wss.clients.size }));
    return;
  }
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end("not found");
});

function refuseUpgrade(socket, status) {
  try { socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); } catch {}
  socket.destroy();
}

httpServer.on("upgrade", (req, socket, head) => {
  socket.on("error", () => {});
  const url = parseUrl(req);
  if (!url) { refuseUpgrade(socket, "400 Bad Request"); return; }
  if (url.pathname !== "/" && url.pathname !== "/ws") { refuseUpgrade(socket, "404 Not Found"); return; }
  const origin = String(req.headers.origin || "");
  if (ALLOWED_ORIGINS.length && !ALLOWED_ORIGINS.includes(origin)) { refuseUpgrade(socket, "403 Forbidden"); return; }
  // Refuse before the handshake: a full server shouldn't spend a WebSocket on a reject.
  if (wss.clients.size >= MAX_CONNECTIONS) { refuseUpgrade(socket, "503 Service Unavailable"); return; }
  const ip = clientIp(req);
  if ((connsByIp.get(ip) || 0) >= MAX_CONN_PER_IP) { refuseUpgrade(socket, "429 Too Many Requests"); return; }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.ip = ip;
    connsByIp.set(ip, (connsByIp.get(ip) || 0) + 1);
    ws.once("close", () => {
      const n = (connsByIp.get(ip) || 1) - 1;
      if (n <= 0) connsByIp.delete(ip); else connsByIp.set(ip, n);
    });
    wss.emit("connection", ws, req);
  });
});

wss.on("connection", (ws, req) => {
  ws.isAlive = true;
  ws.on("pong", () => {
    ws.isAlive = true;
  });
  stats.connection(ws.ip, String(req?.headers?.["user-agent"] || "").slice(0, 300), wss.clients.size);
  let roomCode = null;
  let clientId = null;
  let welcomed = false;
  const arenaState = { ws, fight: null, idx: 0, arena: false };
  let msgWindow = Date.now();
  let msgCount = 0;

  const passBlocked = (code) =>
    passFailRoom.count(`${ws.ip}|${code}`) >= PASS_FAILS_PER_ROOM || passFailIp.count(ws.ip) >= PASS_FAILS_PER_IP;

  ws.on("message", (buf) => {
    // Flood guard: an honest client sends a few messages per second.
    const nowMs = Date.now();
    if (nowMs - msgWindow >= 1000) { msgWindow = nowMs; msgCount = 0; }
    if (++msgCount > MAX_MSGS_PER_SEC) {
      try { ws.close(1008, "Too many messages"); } catch {}
      return;
    }
    let m;
    try {
      m = JSON.parse(String(buf));
    } catch {
      return;
    }
    if (!m || typeof m.t !== "string") return;
    if (!welcomed && handleArena(ws, m, arenaState)) return;
    // One socket, one mode: an arena / tag team connection never turns into
    // a race connection (it would strand its fight or team room).
    if (arenaState.arena) return;

    // ── lobby ──────────────────────────────────────────────
    if (!welcomed) {
      if (m.v !== PROTO_V) {
        send(ws, { t: "reject", reason: "Outdated app — refresh to update" });
        ws.close();
        return;
      }
      if (m.t === "create") {
        const code = cleanStr(m.code, 12).toUpperCase();
        if (!/^[A-Z0-9]{3,12}$/.test(code)) {
          send(ws, { t: "reject", reason: "Bad room code" });
          ws.close();
          return;
        }
        if (rooms.has(code)) {
          send(ws, { t: "reject", reason: "Code taken — retry" });
          ws.close();
          return;
        }
        if (rooms.size >= MAX_ROOMS) {
          send(ws, { t: "reject", reason: "Race service is at capacity — try again shortly" });
          ws.close();
          return;
        }
        const words = sanitizeWords(m.words);
        if (!words) {
          send(ws, { t: "reject", reason: "Bad word list" });
          ws.close();
          return;
        }
        const limit = sanitizeLimit(m.limit);
        const mode = sanitizeMode(m.mode);
        const passcode = typeof m.passcode === "string" && m.passcode.length > 0 ? m.passcode.slice(0, 64) : "";
        clientId = cleanStr(m.clientId, 64) || `c-${Date.now().toString(36)}`;
        const room = {
          code,
          words,
          cum: prefixChars(words),
          limit,
          passcode,
          mode,
          hostId: clientId,
          players: new Map(),
          sockets: new Map(),
          lastMsgAt: new Map(),
          createdAt: Date.now(),
          startsAt: null,
        };
        const me = { id: clientId, name: sanitizeName(m.name), progress: 0, wpm: 0, finished: false };
        room.players.set(clientId, me);
        room.sockets.set(clientId, ws);
        rooms.set(code, room);
        roomCode = code;
        welcomed = true;
        stats.count("raceRoomsCreated");
        send(ws, {
          t: "welcome",
          youId: clientId,
          roster: rosterOf(room),
          words,
          limit,
          isPrivate: !!passcode,
          mode,
          startsAt: null,
          startsIn: null,
        });
        return;
      }
      if (m.t === "join") {
        const code = cleanStr(m.code, 12).toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          send(ws, { t: "reject", reason: "Room not found — host may be offline" });
          ws.close();
          return;
        }
        if (room.passcode && passBlocked(code)) {
          send(ws, { t: "reject", reason: "Too many wrong passcodes — try again in a few minutes" });
          ws.close();
          return;
        }
        if (room.players.size >= room.limit) {
          send(ws, { t: "reject", reason: `Room is full (${room.players.size}/${room.limit})` });
          ws.close();
          return;
        }
        const pass = typeof m.passcode === "string" ? m.passcode.slice(0, 64) : "";
        if (room.passcode && !safeEqual(pass, room.passcode)) {
          passFailRoom.ok(`${ws.ip}|${code}`);
          passFailIp.ok(ws.ip);
          send(ws, { t: "reject", reason: "Wrong passcode" });
          ws.close();
          return;
        }
        clientId = cleanStr(m.clientId, 64) || `c-${Date.now().toString(36)}`;
        if (room.players.has(clientId)) clientId = `${clientId}-${Math.random().toString(36).slice(2, 6)}`;
        const me = { id: clientId, name: sanitizeName(m.name), progress: 0, wpm: 0, finished: false };
        room.players.set(clientId, me);
        room.sockets.set(clientId, ws);
        roomCode = code;
        welcomed = true;
        stats.count("raceJoins");
        send(ws, {
          t: "welcome",
          youId: clientId,
          roster: rosterOf(room),
          words: room.words,
          limit: room.limit,
          isPrivate: !!room.passcode,
          mode: room.mode,
          startsAt: room.startsAt,
          startsIn: room.startsAt == null ? null : room.startsAt - Date.now(),
        });
        emitRoster(room);
        return;
      }
      return;
    }

    // ── in-room ────────────────────────────────────────────
    const room = rooms.get(roomCode);
    if (!room || !room.players.has(clientId)) return;

    if (m.t === "progress") {
      const now = Date.now();
      // No race running yet (or a guest trying to finish before the host
      // starts): progress only counts once the countdown has ended.
      if (room.startsAt == null || now < room.startsAt) return;
      if (now - (room.lastMsgAt.get(clientId) ?? 0) < MIN_MSG_GAP) return;
      room.lastMsgAt.set(clientId, now);
      const cur = room.players.get(clientId);
      if (!cur || cur.finished) return;
      let p = Math.max(0, Math.min(100, Math.round(Number(m.p))));
      let wpm = Math.max(0, Math.min(MAX_WPM, Math.round(Number(m.wpm))));
      if (!Number.isFinite(p) || !Number.isFinite(wpm)) return;
      // Plausibility: nobody types faster than MAX_WPM, so progress (and the
      // WPM it implies) can't run ahead of the clock. Clamp instead of
      // rejecting so a borderline honest update still moves the bar.
      const since = now - room.startsAt;
      const total = room.words.length;
      const reachable = maxWordsTyped(room, since);
      p = Math.min(p, Math.min(100, Math.ceil(((reachable + 1) / total) * 100)));
      const wordsDone = Math.min(total, Math.floor((p / 100) * total) + 1);
      const wpmMax = room.cum[wordsDone] / 5 / (Math.max(since, 2000) / 60000);
      wpm = Math.min(wpm, Math.ceil(wpmMax * 1.15) + 5);
      let finished = m.finished === true;
      if (finished) {
        const ranOut = reachable >= total;
        finished = room.mode.kind === "time"
          ? ranOut || since >= room.mode.seconds * 1000 - 1500
          : ranOut;
      }
      // Time races keep partial progress so standings reflect words typed.
      cur.progress = finished && room.mode.kind === "words" ? 100 : p;
      cur.wpm = wpm;
      if (finished) {
        cur.finished = true;
        cur.finishedAt = now; // server time: comparable across every player
      }
      emitRoster(room);
      if (finished) checkAllDone(room);
    } else if (m.t === "start") {
      if (room.hostId !== clientId) return; // guests can't start
      room.startsAt = Date.now() + START_DELAY_MS;
      for (const pl of room.players.values()) {
        pl.progress = 0;
        pl.wpm = 0;
        pl.finished = false;
        delete pl.finishedAt;
      }
      stats.count("racesStarted");
      broadcast(room, { t: "countdown", startsAt: room.startsAt, startsIn: START_DELAY_MS });
      emitRoster(room);
    } else if (m.t === "ping") {
      send(ws, { t: "pong", now: m.now });
    } else if (m.t === "bye") {
      detachClient(room, roomCode, clientId);
      welcomed = false;
      try {
        ws.close();
      } catch {}
    }
  });

  ws.on("close", () => {
    arenaClose(arenaState);
    if (roomCode && clientId) {
      const room = rooms.get(roomCode);
      if (room && room.players.has(clientId)) detachClient(room, roomCode, clientId);
    }
  });

  ws.on("error", () => {});
});

setInterval(() => {
  for (const c of wss.clients) {
    if (c.isAlive === false) {
      try {
        c.terminate();
      } catch {}
      continue;
    }
    c.isAlive = false;
    try {
      c.ping();
    } catch {}
  }
}, HEARTBEAT_MS).unref?.();

// Save analytics + leaderboard on a clean shutdown (deploys, restarts).
let shuttingDown = false;
async function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[race-server] ${sig}: saving and exiting`);
  await Promise.allSettled([stats.flush(), lbDirty ? saveLb(() => [...lb.values()]) : null]);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

httpServer.listen(PORT, () => {
  const address = httpServer.address();
  const port = typeof address === "object" && address ? address.port : PORT;
  console.log(`[race-server] listening on :${port} — ${rooms.size} rooms, ${lb.size} leaderboard players`);
  console.log(`[race-server] client IPs from: ${TRUST_PROXY === "none" ? "TCP peer (TRUST_PROXY=none)" : `${TRUST_PROXY} proxy headers`}`);
  if (!ALLOWED_ORIGINS.length) console.warn("[race-server] ALLOWED_ORIGINS is not set: any website can open WebSockets to this relay");
  console.log(`[race-server] stats dashboard: ${STATS_TOKEN ? `http://localhost:${port}/admin` : "off (set STATS_TOKEN to enable /admin)"}`);
  console.log(`[race-server] health: http://localhost:${port}/healthz`);
});
