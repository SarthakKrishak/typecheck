// race-server.mjs — authoritative WebSocket relay for Typecheck races.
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

// ── Typecheck Arena: 1v1 matchmaking + fight referee ─────────────────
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
  const style = ["boxer", "kicker", "brawler"].includes(o.style) ? o.style : "brawler";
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
  if (m.t === "mm.queue") {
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
}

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
    res.end(JSON.stringify({ status: "ok", rooms: rooms.size, connections: wss.clients.size }));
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
