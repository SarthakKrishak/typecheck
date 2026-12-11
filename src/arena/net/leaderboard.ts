import { getRaceHttpUrl } from "../../lib/raceUrl";
import { sha256Hex } from "../../lib/sha256";
import { ARENAS, BOT_NAMES, FIGHT_STYLES, INK_COLORS, arenaCpu, isStyle, type FightStyle } from "../game/rules";
import { rng } from "../render/sketch";
import { useArenaStore } from "../store/useArenaStore";

/* ═══════════════════════════════════════════════════════════════════
   Arena leaderboard client.
   • Real players come from the relay server (GET/POST /lb).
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

export type Board = { live: boolean; players: LbPlayer[]; total: number };

const cache = new Map<number, { at: number; board: Board }>();
const FRESH_MS = 20_000;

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
      color: INK_COLORS[(arenaId + i) % INK_COLORS.length]!.hex,
      style: styles[i % styles.length]!,
      trophies, played, wins,
      // Same speed band the arena's CPU actually fights at (see ARENA_CPU).
      bestWpm: Math.round(arenaCpu(arenaId).wpm + (r() - 0.5) * 10),
      cpu: true,
    });
  }
  return out;
}

export function cachedBoard(arenaId: number): Board | null {
  return cache.get(arenaId)?.board ?? null;
}

export async function fetchBoard(arenaId: number, signal?: AbortSignal): Promise<Board> {
  const hit = cache.get(arenaId);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.board;
  const base = getRaceHttpUrl();
  let board: Board = { live: false, players: [], total: 0 };
  if (base) {
    try {
      const res = await fetch(`${base}/lb?arena=${arenaId}&limit=50`, { signal, cache: "no-store" });
      if (res.ok) {
        const j = (await res.json()) as { players?: unknown[]; total?: number };
        const players = (Array.isArray(j.players) ? j.players : []).flatMap((p): LbPlayer[] => {
          const o = p as Record<string, unknown>;
          if (typeof o.pid !== "string" || typeof o.name !== "string") return [];
          const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
          return [{
            pid: o.pid.slice(0, 32), name: o.name.slice(0, 18),
            color: /^#[0-9a-f]{6}$/i.test(String(o.color)) ? String(o.color) : "#1f2937",
            style: isStyle(o.style) ? o.style : "brawler",
            trophies: num(o.trophies), played: num(o.played), wins: num(o.wins), bestWpm: num(o.bestWpm),
          }];
        });
        board = { live: true, players, total: typeof j.total === "number" ? j.total : players.length };
      }
    } catch (e) {
      if ((e as Error)?.name === "AbortError") throw e;
    }
  }
  cache.set(arenaId, { at: Date.now(), board });
  return board;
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
