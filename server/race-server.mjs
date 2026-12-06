// race-server.mjs — authoritative WebSocket relay for KeyKO races.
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
// Protocol (JSON, all messages have string `t`):
//   c->s  {t:"create", v:1, code, name, clientId, words[], limit, passcode, mode}
//   c->s  {t:"join",   v:1, code, name, clientId, passcode}
//   c->s  {t:"progress", p, wpm, finished, finishedAt?}
//   c->s  {t:"start"}            (host only — resets + countdowns everyone)
//   c->s  {t:"bye"} | {t:"ping", now}
//   s->c  {t:"welcome", youId, roster, words, limit, isPrivate, mode, startsAt}
//   s->c  {t:"roster", players} | {t:"countdown", startsAt} | {t:"allDone"}
//   s->c  {t:"reject", reason} | {t:"hostLeft"} | {t:"hostMigrated", newHostId}
//   s->c  {t:"pong", now}
// A `welcome` resolves the join; anything else before it is a lobby failure.

import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { WebSocketServer } from "ws";

// ── Arena leaderboard ────────────────────────────────────────────────
// GET  /lb?arena=<0..6>&limit=50  → { arena, total, players:[{pid,name,color,style,trophies,played,wins,bestWpm}] }
// POST /lb  {clientId,name,color,style,trophies,played,wins,bestWpm} → { ok, pid }
// Players are keyed by pid = sha256(clientId)[0:16]; the clientId itself is
// a private key that never leaves the server, so nobody can overwrite
// someone else's entry from the public list. Stats are self-reported (CPU
// bouts happen client-side), so the server clamps anything implausible:
// trophies can only rise by ≤36 per newly played match.
// Persisted as JSON at LEADERBOARD_FILE (default ./data/leaderboard.json).
const ARENA_MINS = [0, 150, 400, 750, 1200, 1800, 2600];
const LB_FILE = process.env.LEADERBOARD_FILE || "./data/leaderboard.json";
const LB_MAX = 50_000;
const LB_RATE = 30; // requests / minute / IP
const LB_NEW_MAX = 1800; // trophies a brand-new entry may claim
const LB_NEW_MAX_PLAYED = 2000; // and matches
const lbCache = new Map(); // "arena:limit" -> { at, body }
const lb = new Map(); // pid -> entry
const lbHits = new Map(); // ip -> { n, reset }
let lbDirty = false;

try {
  const saved = JSON.parse(readFileSync(LB_FILE, "utf8"));
  if (Array.isArray(saved)) for (const e of saved) if (e && typeof e.pid === "string") lb.set(e.pid, e);
} catch { /* first run */ }

setInterval(() => {
  if (!lbDirty) return;
  lbDirty = false;
  try {
    mkdirSync(dirname(LB_FILE), { recursive: true });
    const tmp = `${LB_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify([...lb.values()]));
    renameSync(tmp, LB_FILE);
  } catch (e) {
    console.warn("[race-server] leaderboard save failed:", e?.message);
  }
}, 5000).unref?.();

function arenaRange(id) {
  const lo = ARENA_MINS[id] ?? 0;
  const hi = ARENA_MINS[id + 1] ?? Infinity;
  return [lo, hi];
}

function lbJson(res, code, body) {
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
  });
  res.end(JSON.stringify(body));
}

/**
 * The caller's real IP. Behind Cloudflare (Render) use CF-Connecting-IP; else
 * the RIGHTMOST X-Forwarded-For hop (appended by our proxy). The leftmost
 * entry is client-supplied and trivially spoofable.
 */
function clientIp(req) {
  const cf = req.headers["cf-connecting-ip"];
  if (typeof cf === "string" && cf) return cf.trim();
  const xff = String(req.headers["x-forwarded-for"] || "").split(",").map((x) => x.trim()).filter(Boolean);
  return xff.length ? xff[xff.length - 1] : req.socket.remoteAddress || "?";
}

function lbRateOk(req) {
  const ip = clientIp(req);
  const now = Date.now();
  const h = lbHits.get(ip);
  if (!h || now > h.reset) { lbHits.set(ip, { n: 1, reset: now + 60_000 }); return true; }
  h.n++;
  return h.n <= LB_RATE;
}
setInterval(() => { const now = Date.now(); for (const [ip, h] of lbHits) if (now > h.reset) lbHits.delete(ip); }, 60_000).unref?.();

function handleLeaderboard(req, res, url) {
  if (req.method === "OPTIONS") { lbJson(res, 204, {}); return; }
  if (!lbRateOk(req)) { lbJson(res, 429, { error: "slow down" }); return; }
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
    let body = "";
    let tooBig = false;
    req.on("data", (c) => {
      if (tooBig) return;
      body += c;
      if (body.length > 2048) { tooBig = true; body = ""; lbJson(res, 413, { error: "too large" }); }
    });
    req.on("end", () => {
      if (tooBig) return;
      let m;
      try { m = JSON.parse(body); } catch { lbJson(res, 400, { error: "bad json" }); return; }
      const clientId = cleanStr(m?.clientId, 64);
      if (clientId.length < 8) { lbJson(res, 400, { error: "bad id" }); return; }
      const pid = createHash("sha256").update(clientId).digest("hex").slice(0, 16);
      const prof = arenaProfile(m);
      const n = (v, max) => (Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v))) : 0);
      const prev = lb.get(pid);
      let played = n(m.played, 1e6);
      let wins = Math.min(n(m.wins, 1e6), played);
      let trophies = Math.min(n(m.trophies, 1e6), played * 36);
      if (prev) {
        // Played/wins never go down. New matches can't arrive faster than one
        // bout takes (~20s incl. intro), so a tampered "played" can't jump.
        // Growth is earned by elapsed time since the last growth: a real ranked
        // bout (search + 7.5s intro + fight + result) takes ≥30s.
        // Honest clients lose nothing: stats are cumulative and catch up later.
        const maxNew = Math.floor((Date.now() - (prev.grownAt ?? prev.updatedAt)) / 30_000);
        played = Math.min(Math.max(played, prev.played), prev.played + maxNew);
        wins = Math.max(Math.min(wins, played), prev.wins);
        const newMatches = played - prev.played;
        trophies = Math.min(trophies, prev.trophies + newMatches * 36);
      } else {
        // A first submission (or after a server reset) may carry a real local
        // career, but not an absurd one.
        trophies = Math.min(trophies, LB_NEW_MAX);
        played = Math.min(played, LB_NEW_MAX_PLAYED);
        wins = Math.min(wins, played);
      }
      const grownAt = !prev || played > prev.played ? Date.now() : (prev.grownAt ?? prev.updatedAt);
      const bestWpm = prev ? Math.max(prev.bestWpm, n(m.bestWpm, 300)) : n(m.bestWpm, 300);
      if (!prev && lb.size >= LB_MAX) {
        let oldest = null;
        for (const e of lb.values()) if (!oldest || e.updatedAt < oldest.updatedAt) oldest = e;
        if (oldest) lb.delete(oldest.pid);
      }
      lb.set(pid, { pid, name: prof.name, color: prof.color, style: prof.style, trophies, played, wins, bestWpm, updatedAt: Date.now(), grownAt });
      lbDirty = true;
      lbCache.clear();
      lbJson(res, 200, { ok: true, pid });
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
const MAX_PROGRESS_JUMP = 30;
const MIN_MSG_GAP = 80; // ms per-client rate limit on progress
const ROOM_TTL_MS = 4 * 60 * 60 * 1000;
const HEARTBEAT_MS = 15_000;

const rooms = new Map(); // CODE -> room

// ── KeyKO: 1v1 matchmaking + fight referee ─────────────────
// Protocol (JSON):
//   c->s {t:"mm.queue", v:1, clientId, profile:{name,color,style,catchphrase}, stats:{played,wins,trophies,bestWpm}, words[]}
//   c->s {t:"mm.cancel"} | {t:"f.state", s:{dealt,self,combo,wpm,acc,act,heavy,seq}} | {t:"bye"}
//   s->c {t:"mm.queued"} | {t:"mm.matched", opponent, words, startsIn}
//   s->c {t:"f.opp", s} | {t:"f.over", winner:"you"|"opp"|"draw", reason:"ko"|"time"|"forfeit"}
// Health is derived from cumulative counters: hp(A) = 100 − dealt(B) − self(A).
// The server is the referee: it caps damage rates and declares the result.
const ARENA_MAX_HP = 100;
const ARENA_ROUND_MS = 99_000;
const ARENA_PRE_FIGHT_MS = 7_500;
const ARENA_MAX_DPS = 25; // generous ceiling (~200 WPM with a full combo)
const ARENA_ACTS = new Set(["jab", "cross", "hook", "kick", "uppercut", "special", "miss"]);
const mmQueue = []; // connection states waiting for an opponent
const MM_QUEUE_MAX = 5000;
const ARENA_SPORTS = new Set(["boxing", "kungfu", "fencing"]);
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
  return { played: n(o.played), wins: n(o.wins), trophies: n(o.trophies), bestWpm: n(o.bestWpm) };
}

function arenaWords(w) {
  if (!Array.isArray(w)) return null;
  const out = w.filter((x) => typeof x === "string" && /^[a-z]{1,20}$/.test(x)).slice(0, 400);
  return out.length >= 50 ? out : null;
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
  f.players.forEach((p, i) => {
    send(p.ws, { t: "f.over", winner: winnerIdx == null ? "draw" : winnerIdx === i ? "you" : "opp", reason });
    p.fight = null;
  });
}

function fightDecide(f) {
  const a = fightHp(f, 0), b = fightHp(f, 1);
  fightEnd(f, Math.abs(a - b) < 0.05 ? null : a > b ? 0 : 1, "time");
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

function startArenaFight(a, b) {
  const now = Date.now();
  const f = {
    id: ++fightSeq,
    players: [a, b],
    state: [{ dealt: 0, self: 0, seq: 0 }, { dealt: 0, self: 0, seq: 0 }],
    startsAt: now + ARENA_PRE_FIGHT_MS,
    over: false,
    timer: null,
  };
  f.timer = setTimeout(() => fightDecide(f), ARENA_PRE_FIGHT_MS + ARENA_ROUND_MS + 1200);
  a.fight = f; a.idx = 0;
  b.fight = f; b.idx = 1;
  const words = a.words;
  // The venue sport is the longest-waiting player's choice.
  const sport = a.sport || "boxing";
  send(a.ws, { t: "mm.matched", opponent: { ...b.profile, stats: b.stats }, words, sport, startsIn: ARENA_PRE_FIGHT_MS });
  send(b.ws, { t: "mm.matched", opponent: { ...a.profile, stats: a.stats }, words, sport, startsIn: ARENA_PRE_FIGHT_MS });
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
    const words = arenaWords(m.words);
    if (!words) { send(ws, { t: "reject", reason: "Bad word list" }); return true; }
    if (mmQueue.length >= MM_QUEUE_MAX) { send(ws, { t: "reject", reason: "Matchmaking is busy — try again shortly" }); return true; }
    st.sport = ARENA_SPORTS.has(m.sport) ? m.sport : "boxing";
    // Private duel: only players sharing the same code are paired.
    const room = typeof m.room === "string" ? m.room.toUpperCase() : "";
    st.room = /^[A-Z0-9]{4,8}$/.test(room) ? room : "";
    st.ws = ws;
    st.profile = arenaProfile(m.profile);
    st.stats = arenaStats(m.stats);
    st.words = words;
    st.arena = true;
    mmQueue.push(st);
    send(ws, { t: "mm.queued" });
    mmTryPair();
    return true;
  }
  if (m.t === "mm.cancel") {
    mmDequeue(st);
    return true;
  }
  if (m.t === "f.state") {
    const f = st.fight;
    if (!f || f.over) return true;
    const now = Date.now();
    if (now < f.startsAt - 500) return true;
    const s = m.s && typeof m.s === "object" ? m.s : {};
    const cur = f.state[st.idx];
    const elapsed = Math.max(0, (now - f.startsAt) / 1000);
    const cap = (elapsed + 1) * ARENA_MAX_DPS;
    const num = (v) => (Number.isFinite(v) ? v : 0);
    const dealt = Math.min(cap, Math.max(cur.dealt, num(s.dealt)));
    const self = Math.min(ARENA_MAX_HP * 2, Math.max(cur.self, num(s.self)));
    cur.dealt = dealt; cur.self = self; cur.seq++;
    const other = f.players[st.idx === 0 ? 1 : 0];
    send(other.ws, {
      t: "f.opp",
      s: {
        dealt, self, seq: cur.seq,
        combo: Math.max(0, Math.min(9999, Math.round(num(s.combo)))),
        wpm: Math.max(0, Math.min(MAX_WPM, Math.round(num(s.wpm)))),
        acc: Math.max(0, Math.min(100, num(s.acc))),
        act: ARENA_ACTS.has(s.act) ? s.act : null,
        heavy: s.heavy === true,
      },
    });
    const hpMe = fightHp(f, st.idx);
    const hpOther = fightHp(f, st.idx === 0 ? 1 : 0);
    if (hpOther <= 0) fightEnd(f, st.idx, "ko");
    else if (hpMe <= 0) fightEnd(f, st.idx === 0 ? 1 : 0, "ko");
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
//   c->s {t:"tt.sport", sport} | {t:"tt.start", words[]} | {t:"tt.state", s} | {t:"tt.forfeit"} | {t:"bye"}
//   s->c {t:"tt.room", code, you, host, phase, sport, teams:[[m|null,m|null],[…]], results}
//   s->c {t:"tt.bout", bout, fighters:[id,id], words, startsIn}
//   s->c {t:"tt.f", bout, side, s} | {t:"tt.boutOver", bout, winner, reason, hp, dealt, match?}
const TT_MAX_ROOMS = Math.max(1, Number(process.env.TT_MAX_ROOMS || 2000));
const TT_ROOM_TTL_MS = 3 * 60 * 60 * 1000;
const TT_FIRST_MS = 6500; // bout intro + 3-2-1 before bout 1
const TT_GAP_MS = 6500; // the K.O. + bout result card between bouts
const TT_NEXT_MS = 6500; // intro + 3-2-1 before bout 2
const TT_TIERS = {
  rookie: { wpm: 28, acc: 0.9 },
  brawler: { wpm: 45, acc: 0.93 },
  veteran: { wpm: 62, acc: 0.95 },
  champion: { wpm: 82, acc: 0.965 },
  legend: { wpm: 105, acc: 0.975 },
};
const TT_BOT_NAMES = [
  "Inkblot", "Scribbles", "Doodlebug", "Smudge", "Eraser Ed", "Graphite Gus", "Margin Max", "Crosshatch",
  "Pencil Pete", "Squiggle", "Blotto", "Sketchy Sam", "Lefty Lines", "Charcoal", "Stickler", "Nib", "Quill", "Tracer",
];
const TT_COLORS = ["#e63946", "#1d4ed8", "#15803d", "#ea580c", "#7e22ce", "#1f2937"];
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
  const tier = TT_TIERS[tierId] ? tierId : "brawler";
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
    idx, ids, words, startsAt: now + preMs, over: false, timer: null, tick: null,
    state: [{ dealt: 0, self: 0, seq: 0 }, { dealt: 0, self: 0, seq: 0 }],
    bots: ids.map((id) => {
      const m = room.members.get(id);
      return m && !m.ws ? ttBot(words, TT_TIERS[m.cpu]?.wpm ?? 45, TT_TIERS[m.cpu]?.acc ?? 0.93, m.profile.style, now + preMs) : null;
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
    const me = {
      id: `p${++ttSeq}`, ws, cpu: null,
      profile: arenaProfile(m.profile), stats: arenaStats(m.stats),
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
    room.teams[t][s] = ttMakeCpu(room, String(m.tier)).id;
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
    const words = arenaWords(m.words);
    if (!words || words.length < 240) { send(ws, { t: "reject", reason: "Bad word list" }); return true; }
    clearTimeout(room.gapTimer);
    room.words = words;
    room.results = [];
    room.phase = "match";
    ttBroadcastRoom(room);
    ttStartBout(room, 0, TT_FIRST_MS);
  } else if (m.t === "tt.state") {
    const f = room.fight;
    const side = f ? f.ids.indexOf(me.id) : -1;
    if (!f || f.over || side < 0) return true;
    const now = Date.now();
    if (now < f.startsAt - 500) return true;
    const s = m.s && typeof m.s === "object" ? m.s : {};
    const cur = f.state[side];
    const num = (v) => (Number.isFinite(v) ? v : 0);
    const cap = (Math.max(0, (now - f.startsAt) / 1000) + 1) * ARENA_MAX_DPS;
    cur.dealt = Math.min(cap, Math.max(cur.dealt, num(s.dealt)));
    cur.self = Math.min(ARENA_MAX_HP * 2, Math.max(cur.self, num(s.self)));
    cur.seq++;
    ttSendAll(room, {
      t: "tt.f", bout: f.idx, side,
      s: {
        dealt: cur.dealt, self: cur.self, seq: cur.seq,
        combo: Math.max(0, Math.min(9999, Math.round(num(s.combo)))),
        wpm: Math.max(0, Math.min(MAX_WPM, Math.round(num(s.wpm)))),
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
  const out = w.filter((x) => typeof x === "string").map((x) => x.slice(0, 40)).slice(0, 150);
  return out.length >= 5 ? out : null;
}

function sanitizeLimit(n) {
  return [2, 4, 8, 16, 32].includes(n) ? n : 8;
}

function rosterOf(room) {
  return [...room.players.values()];
}

function send(ws, msg) {
  if (ws.readyState === 1) {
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

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
const httpServer = createServer((req, res) => {
  const url = new URL(req.url || "/", "http://localhost");
  const pathname = url.pathname;
  if (pathname.startsWith("/lb")) {
    handleLeaderboard(req, res, url);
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

httpServer.on("upgrade", (req, socket, head) => {
  const pathname = new URL(req.url || "/", "http://localhost").pathname;
  if (pathname !== "/" && pathname !== "/ws") {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  const origin = String(req.headers.origin || "");
  if (ALLOWED_ORIGINS.length && !ALLOWED_ORIGINS.includes(origin)) {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  const ip = clientIp(req);
  if ((connsByIp.get(ip) || 0) >= MAX_CONN_PER_IP) {
    socket.write("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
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

wss.on("connection", (ws) => {
  if (wss.clients.size > MAX_CONNECTIONS) {
    send(ws, { t: "reject", reason: "Race service is at capacity — try again shortly" });
    ws.close(1013, "Race service at capacity");
    return;
  }
  ws.isAlive = true;
  ws.on("pong", () => {
    ws.isAlive = true;
  });
  let roomCode = null;
  let clientId = null;
  let welcomed = false;
  const arenaState = { ws, fight: null, idx: 0, arena: false };
  let msgWindow = Date.now();
  let msgCount = 0;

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
        send(ws, {
          t: "welcome",
          youId: clientId,
          roster: rosterOf(room),
          words,
          limit,
          isPrivate: !!passcode,
          mode,
          startsAt: null,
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
        if (room.players.size >= room.limit) {
          send(ws, { t: "reject", reason: `Room is full (${room.players.size}/${room.limit})` });
          ws.close();
          return;
        }
        const pass = typeof m.passcode === "string" ? m.passcode.slice(0, 64) : "";
        if (room.passcode && pass !== room.passcode) {
          send(ws, { t: "reject", reason: "Wrong passcode" });
          ws.close();
          return;
        }
        clientId = cleanStr(m.clientId, 64) || `c-${Date.now().toString(36)}`;
        if (room.players.has(clientId)) clientId = `${clientId}-${Math.random().toString(36).slice(2, 6)}`;
        const me = { id: clientId, name: sanitizeName(m.name), progress: 0, wpm: 0, finished: false };
        room.players.set(clientId, me);
        room.sockets.set(clientId, ws);
        if (room.players.size === 0) {
          room.hostId = clientId;
          room.startsAt = null;
        }
        roomCode = code;
        welcomed = true;
        send(ws, {
          t: "welcome",
          youId: clientId,
          roster: rosterOf(room),
          words: room.words,
          limit: room.limit,
          isPrivate: !!room.passcode,
          mode: room.mode,
          startsAt: room.startsAt,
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
      if (now - (room.lastMsgAt.get(clientId) ?? 0) < MIN_MSG_GAP) return;
      room.lastMsgAt.set(clientId, now);
      const cur = room.players.get(clientId);
      if (!cur || cur.finished) return;
      const p = Math.max(0, Math.min(100, Math.round(Number(m.p))));
      const wpm = Math.max(0, Math.min(MAX_WPM, Math.round(Number(m.wpm))));
      if (!Number.isFinite(p) || !Number.isFinite(wpm)) return;
      if (Math.abs(p - cur.progress) > MAX_PROGRESS_JUMP && !(m.finished && p >= 99)) return;
      cur.progress = m.finished ? 100 : p;
      cur.wpm = wpm;
      if (m.finished) {
        cur.finished = true;
        cur.finishedAt = Number.isFinite(m.finishedAt) ? m.finishedAt : now;
      }
      emitRoster(room);
      if (m.finished) checkAllDone(room);
    } else if (m.t === "start") {
      if (room.hostId !== clientId) return; // guests can't start
      room.startsAt = Date.now() + 3200;
      for (const pl of room.players.values()) {
        pl.progress = 0;
        pl.wpm = 0;
        pl.finished = false;
        delete pl.finishedAt;
      }
      broadcast(room, { t: "countdown", startsAt: room.startsAt });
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
      if (room && room.players.has(clientId)) {
        const wasHost = room.hostId === clientId;
        detachClient(room, roomCode, clientId);
        // If the host vanished and nobody remains, the empty-room TTL cleans up.
        // If guests remain they were already told about migration via hostMigrated.
        void wasHost;
      }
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

httpServer.listen(PORT, () => {
  const address = httpServer.address();
  const port = typeof address === "object" && address ? address.port : PORT;
  console.log(`[race-server] listening on :${port} — ${rooms.size} rooms`);
  console.log(`[race-server] health: http://localhost:${port}/healthz`);
  console.log(`[race-server] frontend: VITE_RACE_WS_URL=ws://localhost:${port} npm run dev`);
});
