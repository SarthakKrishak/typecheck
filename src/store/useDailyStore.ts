import { create } from "zustand";
import { persist } from "zustand/middleware";

export type DailyEntry = { date: string; wpm: number; accuracy: number };
type DailyState = {
  lastDate: string;
  streak: number;
  bestStreak: number;
  history: DailyEntry[];
  record: (date: string, wpm: number, accuracy: number) => { streak: number; isNewBest: boolean } | null;
  todayDone: (today: string) => boolean;
  bestToday: (today: string) => number;
};

function yesterday(date: string): string {
  // Local-calendar yesterday (matches todayKey below)
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(y, (m ?? 1) - 1, d ?? 1);
  dt.setDate(dt.getDate() - 1);
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${dt.getFullYear()}-${mm}-${dd}`;
}

export const useDailyStore = create<DailyState>()(
  persist(
    (set, get) => ({
      lastDate: "",
      streak: 0,
      bestStreak: 0,
      history: [],
      record: (date, wpm, accuracy) => {
        // Guard against corrupt input, OS clock jumps, and time-travel: only
        // sane calendar dates are accepted, otherwise the streak is untouched.
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < "2020-01-01" || date > "2100-12-31") return null;
        if (!Number.isFinite(wpm) || !Number.isFinite(accuracy)) return null;
        const s = get();
        if (s.lastDate === date && s.history.some((h) => h.date === date)) {
          // already done — keep best
          const existing = s.history.find((h) => h.date === date);
          if (existing && wpm > existing.wpm) {
            set({ history: s.history.map((h) => (h.date === date ? { ...h, wpm, accuracy } : h)) });
          }
          return null;
        }
        const continued = s.lastDate === yesterday(date);
        const streak = continued ? s.streak + 1 : 1;
        const wasBest = streak > s.bestStreak;
        const bestStreak = Math.max(s.bestStreak, streak);
        set({
          lastDate: date,
          streak,
          bestStreak,
          history: [{ date, wpm, accuracy }, ...s.history].slice(0, 90),
        });
        return { streak, isNewBest: wasBest };
      },
      todayDone: (today) => get().lastDate === today && get().history.some((h) => h.date === today),
      bestToday: (today) => get().history.find((h) => h.date === today)?.wpm ?? 0,
    }),
    { name: "typecraft_daily_v1" }
  )
);

// Deterministic PRNG — same words worldwide for a given seed
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function todayKey(): string {
  // Local calendar day — streaks must follow the user's midnight, not UTC.
  const n = new Date();
  const mm = String(n.getMonth() + 1).padStart(2, "0");
  const dd = String(n.getDate()).padStart(2, "0");
  return `${n.getFullYear()}-${mm}-${dd}`;
}

export function utcTodayKey(): string {
  // UTC calendar day — the shared daily word list must be identical for every
  // user worldwide, regardless of timezone (streaks still use todayKey).
  const n = new Date();
  const mm = String(n.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(n.getUTCDate()).padStart(2, "0");
  return `${n.getUTCFullYear()}-${mm}-${dd}`;
}
