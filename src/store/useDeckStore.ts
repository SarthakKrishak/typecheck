import { create } from "zustand";
import { persist } from "zustand/middleware";

type DeckState = {
  words: string[];
  enabled: boolean;
  addWords: (ws: string[]) => void;
  remove: (w: string) => void;
  clear: () => void;
  setEnabled: (v: boolean) => void;
};

export const useDeckStore = create<DeckState>()(
  persist(
    (set, get) => ({
      words: [],
      enabled: true,
      addWords: (ws) => {
        const cur = new Set(get().words);
        ws.forEach((w) => {
          const clean = String(w ?? "").trim().toLowerCase().slice(0, 40);
          if (clean) cur.add(clean);
        });
        set({ words: Array.from(cur).slice(0, 100) });
      },
      remove: (w) => {
        const target = String(w ?? "").trim().toLowerCase();
        set({ words: get().words.filter((x) => x.toLowerCase() !== target) });
      },
      clear: () => set({ words: [] }),
      setEnabled: (enabled) => set({ enabled }),
    }),
    {
      name: "typecraft_deck_v1",
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<DeckState>;
        const words = Array.isArray(p.words)
          ? p.words.filter((w): w is string => typeof w === "string" && w.trim().length > 0).map((w) => w.trim().toLowerCase().slice(0, 40)).slice(0, 100)
          : current.words;
        return { ...current, ...p, words, enabled: typeof p.enabled === "boolean" ? p.enabled : current.enabled };
      },
    }
  )
);
