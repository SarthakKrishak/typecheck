import { getRaceHttpUrl } from "../../lib/raceUrl";
import { sha256Hex } from "../../lib/sha256";
import { ARENAS, BOT_NAMES, arenaFor, FIGHT_STYLES, CORNER_COLORS, arenaCpu, isStyle, type FightStyle } from "../game/rules";
import { FIGHTER_COLUMNS, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "../../../server/supabase.mjs";
import { useArenaStore } from "../store/useArenaStore";

/* ═══════════════════════════════════════════════════════════════════
   Arena leaderboard client.
   • Real players come from Supabase, which also pushes every change live.
     The relay referees ranked bouts and is the only one that can write
     there. If Supabase can't be reached, the relay's own copy (GET /lb) is used.
   • Each arena also has a few CPU "house fighters" (clearly labelled)
     so a ladder is never empty, e.g. when the server is offline.
   • Results are cached in memory and shown instantly, then refreshed
     in the background (stale-while-revalidate).
   ═══════════════════════════════════════════════════════════════════ */

export type LbPlayer = {
  pid: string;
  name: string;
  color: string;
  style: FightStyle;
  trophies: number;
  played: number;
  wins: number;
  bestWpm: number;
  cpu?: boolean;
  you?: boolean;
};

/** An arena id, or everyone. */
export type Scope = number | "all";
/** `online`: real players could be loaded. */
export type Board = { online: boolean; players: LbPlayer[]; total: number };

const cache = new Map<Scope, { at: number; board: Board }>();
const FRESH_MS = 20_000;
const LIMIT = 100;

/** `npm run dev` shows the local relay's board; builds use Supabase. */
const useSupabase = import.meta.env.PROD || import.meta.env.VITE_LIVE_LEADERBOARD === "1";

/**
 * Public id = sha256(clientId)[0:16], same as the server computes. Works on
 * plain-HTTP LAN origins too (JS fallback when crypto.subtle is missing).
 */
let myPid: Promise<string> | null = null;
export function publicId(): Promise<string> {
  if (!myPid) {
    const id = useArenaStore.getState().clientId;
    myPid = sha256Hex(id).then((h) => h.slice(0, 16), () => "");
  }
  return myPid;
}

/** Your row as the arena server recorded it (refereed ranked bouts only). */
export type ServerRecord = { trophies: number; played: number; wins: number; bestWpm: number };
let serverMe: ServerRecord | null = null;
export const serverRecord = () => serverMe;

/** Small seeded random generator (mulberry32): every player sees the same house fighters. */
function rng(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic CPU fighters living in an arena's trophy band. */
export function houseFighters(arenaId: number): LbPlayer[] {
  const a = ARENAS[arenaId] ?? ARENAS[0]!;
  const next = ARENAS[arenaId + 1];
  const lo = a.min, hi = next ? next.min - 1 : a.min + 900;
  const r = rng(7919 * (arenaId + 1));
  const styles = FIGHT_STYLES;
  // Unique names per arena: a seeded shuffle of the CPU roster.
  const names = [...BOT_NAMES].sort(() => r() - 0.5);
  const out: LbPlayer[] = [];
  for (let i = 0; i < 8; i++) {
    const trophies = Math.round(lo + (hi - lo) * Math.pow(r(), 1.3));
    const played = Math.max(3, Math.round(trophies / 14 + 4 + r() * 25));
    const wins = Math.min(played, Math.round(played * (0.42 + r() * 0.3)));
    out.push({
      pid: `cpu-${arenaId}-${i}`,
      name: names[i % names.length]!,
      color: CORNER_COLORS[(arenaId + i) % CORNER_COLORS.length]!.hex,
      style: styles[i % styles.length]!,
      trophies, played, wins,
      // Same speed band the arena's CPU actually fights at (see ARENA_CPU).
      bestWpm: Math.round(arenaCpu(arenaId).wpm + (r() - 0.5) * 10),
      cpu: true,
    });
  }
  return out;
}

export function cachedBoard(scope: Scope): Board | null {
  return cache.get(scope)?.board ?? null;
}

function parseRow(p: unknown): LbPlayer | null {
  const o = (p ?? {}) as Record<string, unknown>;
  if (typeof o.pid !== "string" || typeof o.name !== "string") return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
  return {
    pid: o.pid.slice(0, 32), name: o.name.slice(0, 18),
    color: /^#[0-9a-f]{6}$/i.test(String(o.color)) ? String(o.color) : "#1f2937",
    style: isStyle(o.style) ? o.style : "brawler",
    trophies: num(o.trophies), played: num(o.played), wins: num(o.wins), bestWpm: num(o.best_wpm ?? o.bestWpm),
  };
}
const parseRows = (rows: unknown) => (Array.isArray(rows) ? rows : []).map(parseRow).filter((p) => p !== null);

const byRank = (a: LbPlayer, b: LbPlayer) => b.trophies - a.trophies || b.wins - a.wins;

async function fromSupabase(scope: Scope, signal: AbortSignal): Promise<Board> {
  const where = scope === "all" ? "" : `&arena=eq.${scope}`;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/fighters?select=${FIGHTER_COLUMNS}${where}&order=trophies.desc,wins.desc&limit=${LIMIT}`, {
    signal, cache: "no-store", headers: { apikey: SUPABASE_PUBLISHABLE_KEY, prefer: "count=exact" },
  });
  if (!res.ok) throw new Error(`leaderboard ${res.status}`);
  const players = parseRows(await res.json());
  // "0-24/3573": the part after the slash is the full count.
  const total = Number(res.headers.get("content-range")?.split("/")[1]);
  return { online: true, players, total: Number.isFinite(total) ? total : players.length };
}

async function fromRelay(scope: Scope, signal: AbortSignal): Promise<Board> {
  const res = await fetch(`${getRaceHttpUrl()}/lb?arena=${scope}&limit=${LIMIT}`, { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`leaderboard ${res.status}`);
  const j = (await res.json()) as { players?: unknown; total?: number };
  const players = parseRows(j.players);
  return { online: true, players, total: typeof j.total === "number" ? j.total : players.length };
}

export async function fetchBoard(scope: Scope, signal: AbortSignal, force = false): Promise<Board> {
  const hit = cache.get(scope);
  if (!force && hit && Date.now() - hit.at < FRESH_MS) return hit.board;
  const sources = [...(useSupabase ? [fromSupabase] : []), ...(getRaceHttpUrl() ? [fromRelay] : [])];
  let board: Board | null = null;
  for (const load of sources) {
    try {
      board = await load(scope, AbortSignal.any([signal, AbortSignal.timeout(6000)]));
      break;
    } catch {
      signal.throwIfAborted();
    }
  }
  // Nothing reachable: keep what we had rather than blanking the board.
  board ??= hit?.board ?? { online: false, players: [], total: 0 };
  cache.set(scope, { at: Date.now(), board });
  return board;
}

/** Put one changed fighter into a cached board (or take them out if they left the arena). */
export function applyRow(scope: Scope, raw: unknown): { board: Board; pid: string } | null {
  const row = parseRow(raw);
  const board = cache.get(scope)?.board;
  if (!row || !board) return null;
  const others = board.players.filter((p) => p.pid !== row.pid);
  const was = others.length < board.players.length;
  const here = scope === "all" || arenaFor(row.trophies).id === scope;
  // A fighter missing from a full list may already be counted, just further down.
  const complete = board.players.length >= board.total;
  const next: Board = {
    online: true,
    players: here ? [...others, row].sort(byRank).slice(0, LIMIT) : others,
    total: board.total + (here && !was && complete ? 1 : 0) - (!here && was ? 1 : 0),
  };
  cache.set(scope, { at: Date.now(), board: next });
  return { board: next, pid: row.pid };
}

/* ── Live updates ────────────────────────────────────────────────── */

type Client = import("@supabase/realtime-js").RealtimeClient;
let client: Client | null = null;
/** Joins and leaves run one after another, so re-joining a board never overlaps leaving it. */
let turn: Promise<unknown> = Promise.resolve();

/**
 * Listen for changes to one board. The library is only downloaded once a
 * leaderboard is on screen, and the connection closes with the last board.
 */
export function watchBoard(scope: Scope, onRow: (row: unknown) => void, onLive: (live: boolean) => void): () => void {
  if (!useSupabase) return () => {};
  let stopped = false;
  let channel: ReturnType<Client["channel"]> | null = null;
  turn = turn.then(async () => {
    if (stopped) return;
    const { RealtimeClient } = await import("@supabase/realtime-js");
    if (stopped) return;
    client ??= new RealtimeClient(`${SUPABASE_URL.replace(/^http/, "ws")}/realtime/v1`, { params: { apikey: SUPABASE_PUBLISHABLE_KEY } });
    channel = client.channel(`lb:${scope}`, { config: { private: true } });
    channel
      .on("broadcast", { event: "fighter" }, (m) => { if (!stopped) onRow(m.payload); })
      .subscribe((status) => { if (!stopped) onLive(status === "SUBSCRIBED"); });
  }).catch(() => { /* offline: the board falls back to refreshing on a timer */ });
  return () => {
    stopped = true;
    turn = turn.then(() => (channel && client ? client.removeChannel(channel) : null)).catch(() => {});
  };
}

let submitTimer = 0;
/**
 * Sync your name / colour / style to your leaderboard row (debounced).
 * Trophies and results are recorded by the arena server itself when a
 * refereed ranked bout ends, so they aren't sent; the reply carries the
 * server's numbers for your row.
 */
export function submitStats(delay = 1200) {
  window.clearTimeout(submitTimer);
  submitTimer = window.setTimeout(() => {
    const base = getRaceHttpUrl();
    const s = useArenaStore.getState();
    if (!base || s.career.played === 0 || s.profile.name.trim().length < 2) return;
    cache.clear(); // our own row changed
    void fetch(`${base}/lb`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: s.clientId,
        name: s.profile.name.trim(),
        color: s.profile.color,
        style: s.profile.style,
      }),
      keepalive: true,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: unknown) => {
        const o = (j ?? {}) as Record<string, unknown>;
        const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
        serverMe = o.listed === true ? { trophies: num(o.trophies), played: num(o.played), wins: num(o.wins), bestWpm: num(o.bestWpm) } : null;
      })
      .catch(() => { /* offline: try again next time */ });
  }, delay);
}
