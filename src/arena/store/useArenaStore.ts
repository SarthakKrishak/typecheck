import { create } from "zustand";
import { persist } from "zustand/middleware";
import { arenaFor, isSport, isStyle, trophyDelta, type FightStyle, type Sport } from "../game/rules";

/* ═══════════════════════════════════════════════════════════════════
   Arena player store — profile + career, persisted in localStorage.
   ═══════════════════════════════════════════════════════════════════ */

export type FighterProfile = {
  name: string;
  color: string;
  style: FightStyle;
  catchphrase: string;
  /** Favourite discipline. */
  sport: Sport;
};

export type Career = {
  played: number;
  wins: number;
  losses: number;
  draws: number;
  kos: number;
  trophies: number;
  bestTrophies: number;
  bestWpm: number;
  totalDamage: number;
  winStreak: number;
  bestStreak: number;
  practicePlayed: number;
  practiceWins: number;
};

/** What an opponent shows on the versus card. */
export type PublicStats = { played: number; wins: number; trophies: number; bestWpm: number };

export type MatchRecord = {
  at: number;
  ranked: boolean;
  opponent: string;
  opponentIsBot: boolean;
  outcome: "win" | "loss" | "draw";
  ko: boolean;
  wpm: number;
  accuracy: number;
  damage: number;
  maxCombo: number;
  trophyDelta: number;
};

export type MatchSummary = {
  outcome: "win" | "loss" | "draw";
  ko: boolean;
  ranked: boolean;
  opponent: string;
  opponentIsBot: boolean;
  wpm: number;
  accuracy: number;
  damage: number;
  maxCombo: number;
};

/** Sound mixer: a master bus plus three channels, each with its own mute. */
export type AudioChannel = "hits" | "crowd" | "bell";
export type AudioSettings = {
  master: number;
  hits: number;
  crowd: number;
  bell: number;
  mute: { master: boolean; hits: boolean; crowd: boolean; bell: boolean };
};

export const DEFAULT_AUDIO: AudioSettings = {
  master: 0.55,
  hits: 0.7,
  crowd: 0.45,
  bell: 0.55,
  mute: { master: false, hits: false, crowd: false, bell: false },
};

const EMPTY: Career = {
  played: 0, wins: 0, losses: 0, draws: 0, kos: 0, trophies: 0, bestTrophies: 0,
  bestWpm: 0, totalDamage: 0, winStreak: 0, bestStreak: 0, practicePlayed: 0, practiceWins: 0,
};

type State = {
  clientId: string;
  profile: FighterProfile;
  career: Career;
  history: MatchRecord[];
  audio: AudioSettings;
  setProfile: (p: Partial<FighterProfile>) => void;
  setAudio: (a: Partial<Omit<AudioSettings, "mute">> & { mute?: Partial<AudioSettings["mute"]> }) => void;
  recordMatch: (m: MatchSummary) => { delta: number; before: number; after: number; promoted: boolean; demoted: boolean };
  publicStats: () => PublicStats;
  recentWpm: () => number;
};

function newId() {
  try { return crypto.randomUUID(); } catch { return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`; }
}

/** Players who only ever used the retired classic test keep their nickname. */
function legacyName(): string {
  try {
    const raw = localStorage.getItem("typecheck_profile_v1");
    if (raw) {
      const name = JSON.parse(raw)?.state?.name;
      if (typeof name === "string" && name.trim()) return name.trim().slice(0, 18);
    }
  } catch { /* ignore */ }
  return "";
}

export const useArenaStore = create<State>()(
  persist(
    (set, get) => ({
      clientId: newId(),
      profile: { name: legacyName(), color: "#e63946", style: "brawler", catchphrase: "", sport: "boxing" },
      career: { ...EMPTY },
      history: [],
      audio: DEFAULT_AUDIO,
      setProfile: (p) => set((s) => ({ profile: { ...s.profile, ...p } })),
      setAudio: (a) => set((s) => ({ audio: { ...s.audio, ...a, mute: { ...s.audio.mute, ...(a.mute ?? {}) } } })),
      recordMatch: (m) => {
        const s = get();
        const c = { ...s.career };
        const before = c.trophies;
        let delta = 0;
        if (m.ranked) {
          delta = trophyDelta(m.outcome, m.ko);
          c.played += 1;
          if (m.outcome === "win") { c.wins += 1; c.winStreak += 1; if (m.ko) c.kos += 1; }
          else if (m.outcome === "loss") { c.losses += 1; c.winStreak = 0; }
          else { c.draws += 1; }
          c.bestStreak = Math.max(c.bestStreak, c.winStreak);
          c.trophies = Math.max(0, c.trophies + delta);
          delta = c.trophies - before;
          c.bestTrophies = Math.max(c.bestTrophies, c.trophies);
        } else {
          c.practicePlayed += 1;
          if (m.outcome === "win") c.practiceWins += 1;
        }
        c.bestWpm = Math.max(c.bestWpm, Math.round(m.wpm));
        c.totalDamage += Math.round(m.damage);
        const rec: MatchRecord = {
          at: Date.now(), ranked: m.ranked, opponent: m.opponent, opponentIsBot: m.opponentIsBot,
          outcome: m.outcome, ko: m.ko, wpm: Math.round(m.wpm), accuracy: Math.round(m.accuracy),
          damage: Math.round(m.damage), maxCombo: m.maxCombo, trophyDelta: delta,
        };
        set({ career: c, history: [rec, ...s.history].slice(0, 30) });
        const a0 = arenaFor(before).id, a1 = arenaFor(c.trophies).id;
        return { delta, before, after: c.trophies, promoted: a1 > a0, demoted: a1 < a0 };
      },
      publicStats: () => {
        const c = get().career;
        return { played: c.played, wins: c.wins, trophies: c.trophies, bestWpm: c.bestWpm };
      },
      recentWpm: () => {
        const h = get().history.slice(0, 5);
        if (!h.length) return 0;
        return h.reduce((a, r) => a + r.wpm, 0) / h.length;
      },
    }),
    {
      name: "typecheck-arena",
      version: 1,
      // Older saves (single `muted` flag) get the default mixer, mute carried over.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<State> & { muted?: boolean };
        const audio: AudioSettings = {
          ...DEFAULT_AUDIO,
          ...(p.audio ?? {}),
          mute: { ...DEFAULT_AUDIO.mute, ...(p.audio?.mute ?? {}), ...(p.muted ? { master: true } : {}) },
        };
        // Fill in fields added after a save was written (e.g. sport).
        const profile = { ...current.profile, ...(p.profile ?? {}) };
        if (!isSport(profile.sport)) profile.sport = "boxing";
        if (!isStyle(profile.style)) profile.style = "brawler";
        const career = { ...EMPTY, ...(p.career ?? {}) };
        for (const k of Object.keys(EMPTY) as (keyof Career)[]) if (!Number.isFinite(career[k])) career[k] = 0;
        return {
          ...current, profile, audio, career,
          clientId: typeof p.clientId === "string" && p.clientId.length >= 8 ? p.clientId : current.clientId,
          history: Array.isArray(p.history) ? p.history : [],
        };
      },
      partialize: (s) => ({ clientId: s.clientId, profile: s.profile, career: s.career, history: s.history, audio: s.audio }),
    },
  ),
);
