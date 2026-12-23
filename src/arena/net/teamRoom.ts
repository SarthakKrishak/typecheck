import { getRaceWsUrl } from "../../lib/raceUrl";
import { BOT_TIERS, isSport, isStyle, type FightStyle, type Sport } from "../game/rules";
import type { Snapshot } from "../game/fight";
import type { FighterProfile, PublicStats } from "../store/useArenaStore";
import { ARENA_PROTO_V, connectPatiently, sanitizeSnapshot, type FightLink } from "./matchmaking";

/* ═══════════════════════════════════════════════════════════════════
   Tag team (2v2) rooms, client side. One WebSocket per player for the
   whole match; the server (server/race-server.mjs, "tt.*") owns the
   roster, runs the CPUs and referees every bout. Each bout is played
   through a FightLink adapter, so the Fight screen works unchanged.
   ═══════════════════════════════════════════════════════════════════ */

export type TeamIdx = 0 | 1;

export type TeamMember = {
  id: string;
  name: string;
  color: string;
  style: FightStyle;
  catchphrase: string;
  /** CPU tier id (rookie…legend) for a CPU fighter, else null. */
  cpu: string | null;
  stats: PublicStats;
};

export type BoutResult = {
  bout: number;
  winner: TeamIdx | null;
  reason: "ko" | "time" | "forfeit";
  hp: [number, number];
  dealt: [number, number];
};

export type MatchResult = { winner: TeamIdx | null; wins: [number, number]; dmg: [number, number] };

export type TeamRoom = {
  code: string;
  /** Your member id in this room. */
  you: string;
  host: string;
  phase: "lobby" | "match";
  sport: Sport;
  /** teams[t][0] fights bout 1, teams[t][1] fights bout 2. */
  teams: [(TeamMember | null)[], (TeamMember | null)[]];
  results: BoutResult[];
};

export type BoutStart = { seq: number; bout: number; fighters: [string, string]; words: string[]; startsAt: number };

export type TeamEvent =
  | { t: "room"; room: TeamRoom }
  | { t: "bout"; start: BoutStart }
  | { t: "f"; bout: number; side: TeamIdx; s: Snapshot }
  | { t: "boutOver"; result: BoutResult; match: MatchResult | null }
  | { t: "closed" };

export const TEAM_NAMES = ["Red corner", "Blue corner"] as const;
export const TEAM_COLORS = ["#e63946", "#1d4ed8"] as const;
/** Bouts in a match: each team's first pair, then the second pair. */
export const BOUTS = 2;

const ESC = /\p{Cc}/gu;
const str = (s: unknown, max: number) => String(s ?? "").replace(ESC, "").slice(0, max);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);
const teamIdx = (v: unknown): TeamIdx | null => (v === 0 || v === 1 ? v : null);
const pair = (v: unknown): [number, number] => (Array.isArray(v) ? [num(v[0]), num(v[1])] : [0, 0]);

function member(raw: unknown): TeamMember | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const st = (o.stats && typeof o.stats === "object" ? o.stats : {}) as Record<string, unknown>;
  const id = str(o.id, 24);
  if (!id) return null;
  return {
    id,
    name: str(o.name, 18) || "Fighter",
    color: /^#[0-9a-f]{6}$/i.test(String(o.color)) ? String(o.color) : "#1f2937",
    style: isStyle(o.style) ? o.style : "brawler",
    catchphrase: str(o.catchphrase, 48),
    cpu: typeof o.cpu === "string" && BOT_TIERS.some((t) => t.id === o.cpu) ? o.cpu : null,
    stats: { played: num(st.played), wins: num(st.wins), trophies: num(st.trophies), bestWpm: num(st.bestWpm) },
  };
}

function result(o: Record<string, unknown>): BoutResult {
  return {
    bout: num(o.bout),
    winner: teamIdx(o.winner),
    reason: o.reason === "ko" || o.reason === "forfeit" ? o.reason : "time",
    hp: pair(o.hp),
    dealt: pair(o.dealt),
  };
}

function room(o: Record<string, unknown>): TeamRoom {
  const t = Array.isArray(o.teams) ? o.teams : [];
  const team = (x: unknown) => [0, 1].map((i) => member(Array.isArray(x) ? x[i] : null));
  return {
    code: str(o.code, 12),
    you: str(o.you, 24),
    host: str(o.host, 24),
    phase: o.phase === "match" ? "match" : "lobby",
    sport: isSport(o.sport) ? o.sport : "boxing",
    teams: [team(t[0]), team(t[1])],
    results: Array.isArray(o.results) ? o.results.filter((r) => r && typeof r === "object").map((r) => result(r as Record<string, unknown>)) : [],
  };
}

/** Which team a member is on (or null). */
export function teamOf(r: TeamRoom, id: string): TeamIdx | null {
  if (r.teams[0].some((m) => m?.id === id)) return 0;
  if (r.teams[1].some((m) => m?.id === id)) return 1;
  return null;
}

export function findMember(r: TeamRoom, id: string): TeamMember | null {
  for (const t of r.teams) for (const m of t) if (m?.id === id) return m;
  return null;
}

/** Bouts won by each team so far (from the room's results). */
export function score(results: BoutResult[]): [number, number] {
  const s: [number, number] = [0, 0];
  for (const r of results) if (r.winner != null) s[r.winner]++;
  return s;
}

export class TeamLink {
  room: TeamRoom | null = null;
  private listeners = new Set<(e: TeamEvent) => void>();
  private closed = false;
  private boutSeq = 0;
  private ws: WebSocket;

  private constructor(ws: WebSocket) { this.ws = ws; }

  /** Create (host) or join a room. Rejects with the server's reason. */
  static async open(opts: {
    create: boolean; code: string; me: FighterProfile; stats: PublicStats; clientId: string;
    signal: AbortSignal; onRetry: () => void;
  }): Promise<TeamLink> {
    const url = getRaceWsUrl();
    if (!url) throw new Error("Tag team needs the arena server, and it isn't configured here.");
    let ws: WebSocket;
    try { ws = await connectPatiently(url, opts.signal, opts.onRetry); } catch { throw new Error("The arena server couldn't be reached. Try again in a moment."); }
    return new Promise<TeamLink>((resolve, reject) => {
      const link = new TeamLink(ws);
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch { /* noop */ }
        reject(new Error("The arena server didn't answer. Try again in a moment."));
      }, 8000);
      ws.onmessage = (e) => {
        let m: Record<string, unknown>;
        try { m = JSON.parse(String(e.data)); } catch { return; }
        if (!m || typeof m.t !== "string") return;
        if (!settled && m.t === "reject") {
          settled = true;
          window.clearTimeout(timer);
          try { ws.close(); } catch { /* noop */ }
          reject(new Error(str(m.reason, 120) || "Couldn't open the team room."));
          return;
        }
        link.handle(m);
        if (!settled && link.room) {
          settled = true;
          window.clearTimeout(timer);
          resolve(link);
        }
      };
      ws.onclose = () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          reject(new Error("The arena server closed the connection."));
        } else if (!link.closed) {
          link.closed = true;
          link.emit({ t: "closed" });
        }
      };
      const p = opts.me;
      link.send({
        t: opts.create ? "tt.create" : "tt.join",
        v: ARENA_PROTO_V,
        code: opts.code,
        clientId: opts.clientId,
        profile: { name: p.name, color: p.color, style: p.style, catchphrase: p.catchphrase },
        stats: opts.stats,
        sport: p.sport,
      });
    });
  }

  subscribe(fn: (e: TeamEvent) => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private emit(e: TeamEvent) {
    for (const fn of [...this.listeners]) fn(e);
  }

  private handle(m: Record<string, unknown>) {
    switch (m.t) {
      case "tt.room":
        this.room = room(m);
        this.emit({ t: "room", room: this.room });
        break;
      case "tt.bout": {
        const f = Array.isArray(m.fighters) ? m.fighters : [];
        const words = Array.isArray(m.words) ? m.words.filter((x): x is string => typeof x === "string" && /^[a-z]{1,20}$/.test(x)) : [];
        if (words.length < 50) return;
        const startsIn = Math.max(2000, Math.min(15000, num(m.startsIn) || 6500));
        this.emit({
          t: "bout",
          start: { seq: ++this.boutSeq, bout: num(m.bout), fighters: [str(f[0], 24), str(f[1], 24)], words, startsAt: performance.now() + startsIn },
        });
        break;
      }
      case "tt.f": {
        const side = teamIdx(m.side);
        const s = sanitizeSnapshot(m.s);
        if (side != null && s) this.emit({ t: "f", bout: num(m.bout), side, s });
        break;
      }
      case "tt.boutOver": {
        const mt = m.match && typeof m.match === "object" ? (m.match as Record<string, unknown>) : null;
        this.emit({
          t: "boutOver",
          result: result(m),
          match: mt ? { winner: teamIdx(mt.winner), wins: pair(mt.wins), dmg: pair(mt.dmg) } : null,
        });
        break;
      }
    }
  }

  private send(m: unknown) {
    try { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); } catch { /* drop */ }
  }

  /* ── Room actions (the server checks who may do what) ─────────── */
  switchTeam() { this.send({ t: "tt.switch" }); }
  swap(team: TeamIdx) { this.send({ t: "tt.swap", team }); }
  addCpu(team: TeamIdx, tier: string) { this.send({ t: "tt.cpu", team, tier }); }
  kick(id: string) { this.send({ t: "tt.kick", id }); }
  setSport(sport: Sport) { this.send({ t: "tt.sport", sport }); }
  start(words: string[]) { this.send({ t: "tt.start", words }); }
  forfeit() { this.send({ t: "tt.forfeit" }); }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.ws.onclose = null;
    this.send({ t: "bye" });
    try { this.ws.close(); } catch { /* noop */ }
  }

  /**
   * One bout as a FightLink, seen from `mySide` (your team is always on the
   * left). Closing it only detaches the bout; the room connection stays up.
   */
  boutLink(bout: number, mySide: TeamIdx, participant: boolean): FightLink {
    const link: FightLink = {
      onOpp: null, onOver: null, onDrop: null, onLeft: null,
      send: (s) => { if (participant) this.send({ t: "tt.state", s }); },
      close: () => unsub(),
    };
    const unsub = this.subscribe((e) => {
      if (e.t === "f") {
        if (e.bout !== bout) return;
        if (e.side === mySide) link.onLeft?.(e.s);
        else link.onOpp?.(e.s);
      } else if (e.t === "boutOver" && e.result.bout === bout) {
        const w = e.result.winner;
        link.onOver?.({ winner: w == null ? "draw" : w === mySide ? "you" : "opp", reason: e.result.reason });
      } else if (e.t === "closed") link.onDrop?.();
    });
    return link;
  }
}
