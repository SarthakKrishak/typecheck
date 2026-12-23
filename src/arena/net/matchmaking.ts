import { getRaceWsUrl } from "../../lib/raceUrl";
import { FIGHT_WORDS } from "../../../server/words.mjs";
import { ARENAS, arenaCpu, arenaFor, BOT_NAMES, BOT_TIERS, FIGHT_STYLES, CORNER_COLORS, isSport, isStyle, type BotTier, type FightStyle, type Sport } from "../game/rules";
import { houseFighters } from "./leaderboard";
import { emptySnapshot, type Snapshot } from "../game/fight";
import type { FighterProfile, PublicStats } from "../store/useArenaStore";

/* ═══════════════════════════════════════════════════════════════════
   Matchmaking.
   With a relay (server/race-server.mjs, VITE_RACE_WS_URL) players are
   paired for real. Without one — or if nobody shows up in time — you
   get a CPU opponent, clearly labelled as such in the UI.
   ═══════════════════════════════════════════════════════════════════ */

export const ARENA_PROTO_V = 1;
/** Generous enough for a host that's briefly slow to answer. */
const CONNECT_MS = 8000;
/** How long a ranked search waits for a real player before a CPU steps in. */
export const SEARCH_MS = 30000;
/** How long to wait for the server to set up its CPU before running one locally. */
const CPU_REPLY_MS = 5000;
/** How long a private duel waits for the invited friend. */
const DUEL_WAIT_MS = 5 * 60 * 1000;
/** Friends' rooms keep knocking this long: a sleeping relay can take a while to boot. */
const WAKE_MS = 60_000;

/** A short, unambiguous invite code (no 0/O/1/I). */
export function newDuelCode(): string {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => abc[b % abc.length]).join("");
}

export const isDuelCode = (c: unknown): c is string => typeof c === "string" && /^[A-Z0-9]{4,8}$/.test(c);
/** Versus card + 3-2-1 countdown before the bell. */
const PRE_FIGHT_MS = 12500;
/** The 3-2-1 on its own. */
export const COUNTDOWN_MS = 3600;

export type Opponent = {
  name: string;
  color: string;
  style: FightStyle;
  catchphrase: string;
  stats: PublicStats | null;
  isBot: boolean;
  tier?: BotTier;
  bot?: { wpm: number; accuracy: number };
  /** Ranked fallback CPUs are house fighters of this arena. */
  cpuArena?: string;
};

export type FightOver = { winner: "you" | "opp" | "draw"; reason: "ko" | "time" | "forfeit" };

export interface FightLink {
  send(s: Snapshot): void;
  onOpp: ((s: Snapshot) => void) | null;
  /** Spectating only: snapshots for the left-hand fighter (your teammate). */
  onLeft?: ((s: Snapshot) => void) | null;
  onOver: ((o: FightOver) => void) | null;
  onDrop: (() => void) | null;
  /** The ending, if it arrived before the ring was on screen (rival quit during the intro). */
  early?: FightOver | "drop";
  /** Server-run CPU bouts: skip the intro (the referee moves the bell up too). */
  skip?(): void;
  close(): void;
}

/** A colour that isn't yours, so two fighters never wear the same ink. */
export function distinctColor(theirs: string, mine: string): string {
  if (theirs.toLowerCase() !== mine.toLowerCase()) return theirs;
  return CORNER_COLORS.find((c) => c.hex.toLowerCase() !== mine.toLowerCase())!.hex;
}

export type MatchTicket = {
  opponent: Opponent;
  /** The venue for this bout (an online bout uses the longest waiter's pick). */
  sport: Sport;
  words: string[];
  /** performance.now() timestamp when the bell rings. */
  startsAt: number;
  link: FightLink | null;
};

export function fightWords(n = 240): string[] {
  const out: string[] = [];
  let prev = "";
  while (out.length < n) {
    const w = pick(FIGHT_WORDS);
    if (w !== prev) out.push(w);
    prev = w;
  }
  return out;
}

const pick = <T,>(a: readonly T[]) => a[Math.floor(Math.random() * a.length)]!;

const CPU_LINES = ["I don't get tired. You do.", "My keyboard has no backspace.", "I was compiled for this.", "Error 404: mercy not found.", "Typing at the speed of fight."];
export const closestTier = (wpm: number) =>
  BOT_TIERS.reduce((best, t) => (Math.abs(t.wpm - wpm) < Math.abs(best.wpm - wpm) ? t : best), BOT_TIERS[0]!);

/**
 * Ranked fallback: one of the CPU house fighters that live in the player's
 * arena (the same ones listed on that arena's leaderboard), fighting at that
 * arena's strength. Climb an arena and the CPUs get faster and cleaner.
 */
function makeArenaBot(me: FighterProfile, trophies: number): Opponent {
  const arena = arenaFor(trophies);
  const strength = arenaCpu(arena.id);
  const house = houseFighters(arena.id);
  const h = pick(house);
  // Fights a touch under their listed best on average, like a real typist.
  const wpm = Math.max(18, Math.round(h.bestWpm * (0.9 + Math.random() * 0.1)));
  return houseOpponent(me, arena.id, h, wpm, strength.accuracy);
}

function houseOpponent(me: FighterProfile, arenaId: number, h: ReturnType<typeof houseFighters>[number], wpm: number, accuracy: number): Opponent {
  return {
    name: h.name,
    color: distinctColor(h.color, me.color),
    style: h.style,
    catchphrase: pick(CPU_LINES),
    stats: { played: h.played, wins: h.wins, trophies: h.trophies, bestWpm: h.bestWpm },
    isBot: true,
    tier: closestTier(wpm),
    bot: { wpm, accuracy },
    cpuArena: (ARENAS[arenaId] ?? ARENAS[0]!).name,
  };
}

/** The server's ranked CPU: one of the arena's house fighters, at the strength the server chose. */
function serverCpuOpponent(me: FighterProfile, raw: unknown): Opponent | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const int = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : lo);
  const arenaId = int(o.arena, 0, ARENAS.length - 1);
  const house = houseFighters(arenaId);
  const h = house[int(o.house, 0, house.length - 1)]!;
  const wpm = int(o.wpm, 10, 300);
  const accuracy = typeof o.acc === "number" && Number.isFinite(o.acc) ? Math.max(0.5, Math.min(1, o.acc)) : arenaCpu(arenaId).accuracy;
  return houseOpponent(me, arenaId, h, wpm, accuracy);
}

/** Practice CPU of a chosen difficulty tier. */
function makeBot(me: FighterProfile, opts: { tier: BotTier }): Opponent {
  const tier = opts.tier;
  const wpm = tier.wpm + Math.round((Math.random() - 0.5) * 6);
  const colors = CORNER_COLORS.filter((c) => c.hex !== me.color);
  return {
    name: pick(BOT_NAMES),
    color: pick(colors).hex,
    style: pick(FIGHT_STYLES),
    catchphrase: pick(CPU_LINES),
    stats: null,
    isBot: true,
    tier,
    bot: { wpm, accuracy: tier.accuracy },
  };
}

type ServerMsg =
  | { t: "mm.queued" }
  | { t: "mm.matched"; opponent: { name: string; color: string; style: FightStyle; catchphrase: string; stats: PublicStats; cpu?: unknown }; words: string[]; sport?: string; startsIn: number }
  | { t: "f.opp"; s: Snapshot }
  | { t: "f.over"; winner: "you" | "opp" | "draw"; reason: "ko" | "time" | "forfeit" }
  | { t: "reject"; reason: string };

export function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch (e) { reject(e); return; }
    const timer = window.setTimeout(() => { try { ws.close(); } catch { /* noop */ } reject(new Error("timeout")); }, CONNECT_MS);
    ws.onopen = () => { window.clearTimeout(timer); resolve(ws); };
    ws.onerror = () => { window.clearTimeout(timer); reject(new Error("unreachable")); };
  });
}

/** Connect for something only the relay can host, retrying while it wakes up. */
export async function connectPatiently(url: string, signal: AbortSignal, onRetry: () => void): Promise<WebSocket> {
  const until = performance.now() + WAKE_MS;
  for (;;) {
    try { return await connect(url); } catch (e) {
      if (signal.aborted || performance.now() > until) throw e;
      onRetry();
      await sleep(1500, signal);
    }
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException("aborted", "AbortError")); return; }
    const t = window.setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { window.clearTimeout(t); reject(new DOMException("aborted", "AbortError")); }, { once: true });
  });

const ESC = /\p{Cc}/gu;
const clean = (s: unknown, max: number) => String(s ?? "").replace(ESC, "").slice(0, max);

export function sanitizeSnapshot(raw: unknown): Snapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const num = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : 0);
  const acts = ["jab", "cross", "hook", "kick", "uppercut", "special", "miss"];
  return {
    ...emptySnapshot(),
    dealt: num(o.dealt, 1000), self: num(o.self, 1000), combo: num(o.combo, 9999),
    wpm: num(o.wpm, 400), acc: num(o.acc, 100), seq: num(o.seq, 1e9),
    act: typeof o.act === "string" && acts.includes(o.act) ? (o.act as Snapshot["act"]) : null,
    heavy: o.heavy === true,
  };
}

export async function searchMatch(opts: {
  me: FighterProfile;
  stats: PublicStats;
  clientId: string;
  signal: AbortSignal;
  /** Abort to stop waiting for a human and fight an arena CPU right away. */
  skip?: AbortSignal;
  onStatus: (s: string) => void;
  /** Called once queued, with the performance.now() time a CPU will step in. */
  onQueued?: (cpuAt: number) => void;
  /** Private duel code: only a friend with the same code is matched, never a CPU. */
  room?: string;
}): Promise<MatchTicket> {
  const { signal } = opts;
  const duel = isDuelCode(opts.room) ? opts.room : "";
  const words = fightWords();
  const botTicket = (): MatchTicket => ({
    opponent: makeArenaBot(opts.me, opts.stats.trophies),
    sport: opts.me.sport,
    words,
    startsAt: performance.now() + PRE_FIGHT_MS,
    link: null,
  });

  const url = getRaceWsUrl();
  if (!url && duel) throw new Error("duel-offline");
  if (!url) {
    opts.onStatus("Scouting the gym for challengers…");
    await sleep(1500 + Math.random() * 1000, signal);
    return botTicket();
  }

  let ws: WebSocket;
  try {
    opts.onStatus("Connecting to the arena…");
    ws = duel
      ? await connectPatiently(url, signal, () => opts.onStatus("Waking up the arena server…"))
      : await connect(url);
  } catch {
    if (signal.aborted) throw new DOMException("aborted", "AbortError");
    if (duel) throw new Error("duel-offline");
    opts.onStatus("Arena server is napping — finding a sparring partner…");
    await sleep(900, signal);
    return botTicket();
  }
  // Cancelled while connecting: never join the queue as a ghost.
  if (signal.aborted) { ws.close(); throw new DOMException("aborted", "AbortError"); }

  return new Promise<MatchTicket>((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => { if (!done) { done = true; window.clearTimeout(giveUp); fn(); } };
    const send = (m: unknown) => { try { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); } catch { /* drop */ } };

    /** Last resort: a CPU simulated on this device (not refereed, no global ranking). */
    const localCpu = (msg: string) => finish(() => {
      window.clearTimeout(cpuWait);
      send({ t: "mm.cancel" });
      try { ws.close(); } catch { /* noop */ }
      opts.onStatus(msg);
      resolve(botTicket());
    });
    // Ranked fallback: ask the server for its arena CPU, so the bout is
    // refereed (and ranked) like a real one. Older servers ignore mm.cpu,
    // so after CPU_REPLY_MS we fight a local CPU instead.
    let cpuWait = 0;
    const toCpu = (msg: string) => {
      if (done || cpuWait) return;
      if (ws.readyState !== WebSocket.OPEN) { localCpu(msg); return; }
      opts.onStatus(msg);
      send({ t: "mm.cpu" });
      cpuWait = window.setTimeout(() => localCpu(msg), CPU_REPLY_MS);
    };
    const giveUp = duel
      ? window.setTimeout(() => finish(() => {
        send({ t: "mm.cancel" });
        try { ws.close(); } catch { /* noop */ }
        reject(new Error("duel-timeout"));
      }), DUEL_WAIT_MS)
      : window.setTimeout(() => toCpu("No challengers right now — a CPU steps into the ring!"), SEARCH_MS);
    if (!duel) opts.onQueued?.(performance.now() + SEARCH_MS);
    if (opts.skip?.aborted) toCpu("A CPU steps into the ring!");
    else opts.skip?.addEventListener("abort", () => toCpu("A CPU steps into the ring!"), { once: true });

    signal.addEventListener("abort", () => finish(() => {
      window.clearTimeout(cpuWait);
      send({ t: "mm.cancel" });
      try { ws.close(); } catch { /* noop */ }
      reject(new DOMException("aborted", "AbortError"));
    }), { once: true });

    // `over` once the referee has ruled: after that, closing is just leaving.
    let over = false;
    const link: FightLink = {
      onOpp: null, onOver: null, onDrop: null,
      send: (s) => send({ t: "f.state", s }),
      skip: () => send({ t: "f.skip" }),
      close: () => {
        ws.onclose = null;
        // Mid-bout, "bye" is how a player forfeits; the referee treats a
        // dropped socket the same way.
        if (!over) send({ t: "bye" });
        try { ws.close(); } catch { /* noop */ }
      },
    };

    ws.onmessage = (e) => {
      let m: ServerMsg;
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (!m || typeof m.t !== "string") return;
      if (m.t === "mm.queued") opts.onStatus(duel ? "Waiting for your friend to accept…" : "In the queue — waiting for a challenger…");
      else if (m.t === "reject") {
        finish(() => {
          window.clearTimeout(cpuWait);
          try { ws.close(); } catch { /* noop */ }
          if (duel) reject(new Error("duel-offline")); else resolve(botTicket());
        });
      } else if (m.t === "mm.matched") {
        window.clearTimeout(cpuWait);
        const o = m.opponent ?? ({} as never);
        const st = (o.stats ?? {}) as Partial<PublicStats>;
        const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
        const opp: Opponent = serverCpuOpponent(opts.me, o.cpu) ?? {
          name: clean(o.name, 18) || "Challenger",
          // Two fighters in the same ink would be impossible to tell apart.
          color: distinctColor(/^#[0-9a-f]{6}$/i.test(String(o.color)) ? String(o.color) : "#1d4ed8", opts.me.color),
          style: isStyle(o.style) ? o.style : "brawler",
          catchphrase: clean(o.catchphrase, 48),
          stats: { played: n(st.played), wins: n(st.wins), trophies: n(st.trophies), bestWpm: n(st.bestWpm) },
          isBot: false,
        };
        const w = Array.isArray(m.words) ? m.words.filter((x): x is string => typeof x === "string" && /^[a-z]{1,20}$/.test(x)) : [];
        const startsIn = typeof m.startsIn === "number" ? Math.max(3000, Math.min(15000, m.startsIn)) : PRE_FIGHT_MS;
        const sport: Sport = isSport(m.sport) ? m.sport : "boxing";
        finish(() => resolve({ opponent: opp, sport, words: w.length >= 50 ? w : words, startsAt: performance.now() + startsIn, link }));
      } else if (m.t === "f.opp") {
        const s = sanitizeSnapshot(m.s);
        if (s) link.onOpp?.(s);
      } else if (m.t === "f.over") {
        over = true;
        const winner = m.winner === "you" || m.winner === "opp" ? m.winner : "draw";
        const reason = m.reason === "ko" || m.reason === "forfeit" ? m.reason : "time";
        if (link.onOver) link.onOver({ winner, reason });
        else link.early = { winner, reason };
      }
    };
    ws.onclose = () => {
      window.clearTimeout(cpuWait);
      if (!done) finish(() => (duel ? reject(new Error("duel-offline")) : resolve(botTicket())));
      else if (link.onDrop) link.onDrop();
      else link.early ??= "drop";
    };

    send({
      t: "mm.queue",
      v: ARENA_PROTO_V,
      clientId: opts.clientId,
      profile: { name: opts.me.name, color: opts.me.color, style: opts.me.style, catchphrase: opts.me.catchphrase },
      stats: opts.stats,
      words,
      sport: opts.me.sport,
      ...(duel ? { room: duel } : {}),
    });
  });
}

/** Practice: a CPU of the chosen tier, or the same one again for a rematch (no intro). */
export function practiceTicket(me: FighterProfile, tier: BotTier, rematch?: Opponent): MatchTicket {
  return {
    opponent: rematch ?? makeBot(me, { tier }),
    sport: me.sport,
    words: fightWords(),
    startsAt: performance.now() + (rematch ? COUNTDOWN_MS : PRE_FIGHT_MS),
    link: null,
  };
}
