/* ═══════════════════════════════════════════════════════════════════
   Arena rules — the single source of truth for how typing becomes
   fighting. The race server mirrors MAX_HP / ROUND_SECONDS / damage caps.
   ═══════════════════════════════════════════════════════════════════ */

export const MAX_HP = 100;
export const ROUND_SECONDS = 99;
/** HP lost when you submit a misspelled word (you trip over your own feet). */
export const MISS_SELF_DAMAGE = 3;
/** Words in a combo before blows turn heavy / a special move fires. */
export const HEAVY_AT = 5;
export const SPECIAL_EVERY = 10;

export type AttackKind = "jab" | "cross" | "hook" | "kick" | "uppercut" | "special";
export type FightStyle = "boxer" | "kicker" | "brawler" | "ninja" | "heavy";
export const FIGHT_STYLES: readonly FightStyle[] = ["boxer", "kicker", "brawler", "ninja", "heavy"];
export const isStyle = (v: unknown): v is FightStyle => (FIGHT_STYLES as readonly unknown[]).includes(v);

/* ── Sports ──────────────────────────────────────────────────────────
   Every sport uses the same damage rules (so mixed matchmaking is fair);
   they differ in venue, gear, animations, shouts and sounds. */
export type Sport = "boxing" | "kungfu" | "fencing" | "archery";

export const SPORTS: { id: Sport; label: string; venue: string; blurb: string }[] = [
  { id: "boxing", label: "Boxing", venue: "the ring", blurb: "Gloves up. Jabs, hooks and uppercuts between the ropes." },
  { id: "kungfu", label: "Kung Fu", venue: "the dojo", blurb: "Bare fists, palm strikes and flying kicks on the mat." },
  { id: "fencing", label: "Fencing", venue: "the piste", blurb: "Steel and footwork: thrust, lunge and flèche for the touch." },
  { id: "archery", label: "Archery", venue: "the range", blurb: "Bows drawn across the lane: snap shots, sky lobs and triple volleys." },
];

export const isSport = (v: unknown): v is Sport => v === "boxing" || v === "kungfu" || v === "fencing" || v === "archery";

/** Comic shouts per sport and move. */
export const SPORT_SHOUTS: Record<Sport, Record<AttackKind, string[]>> = {
  boxing: {
    jab: ["POW!", "BIP!", "TAP!"], cross: ["BAM!", "WHAP!", "SMACK!"], hook: ["WHACK!", "THWACK!", "BOFF!"],
    kick: ["THUD!", "WHUMP!", "KRAK!"], uppercut: ["KAPOW!", "SOCK!", "BLAM!"], special: ["KA-BOOM!", "SUPER!", "ULTRA!"],
  },
  kungfu: {
    jab: ["HI-YA!", "HAI!", "TAK!"], cross: ["WA-TAH!", "HUAH!", "SHA!"], hook: ["KIAI!", "HO-WAH!", "HYAH!"],
    kick: ["HWAA!", "KICK!", "THWAP!"], uppercut: ["HAAA!", "RISING!", "WHAM!"], special: ["DRAGON!", "TIGER!", "CRANE!"],
  },
  fencing: {
    jab: ["TOUCHÉ!", "TIC!", "HIT!"], cross: ["TOUCHÉ!", "RIPOSTE!", "TING!"], hook: ["PARRY!", "CLANG!", "SWISH!"],
    kick: ["LUNGE!", "TOUCHÉ!", "ZING!"], uppercut: ["PRISE!", "TOUCHÉ!", "SHING!"], special: ["FLÈCHE!", "EN GARDE!", "C'EST LA!"],
  },
  archery: {
    jab: ["THWIP!", "ZIP!", "TOK!"], cross: ["TWANG!", "THUNK!", "WHAM!"], hook: ["LOB!", "PLINK!", "INCOMING!"],
    kick: ["THWACK!", "STEADY!", "ZING!"], uppercut: ["SKY SHOT!", "WHIZZ!", "FWIP!"], special: ["VOLLEY!", "BULLSEYE!", "TRIPLE!"],
  },
};
export type Side = "L" | "R";

export type Attack = { kind: AttackKind; dmg: number; heavy: boolean };

/**
 * Damage for one cleanly typed word.
 * `combo` is the streak count INCLUDING this word (1 = first clean word).
 */
export function wordAttack(word: string, combo: number, style: FightStyle, n: number): Attack {
  const len = Math.min(12, word.length);
  const base = 1 + 0.35 * len;
  if (combo > 0 && combo % SPECIAL_EVERY === 0) {
    return { kind: "special", dmg: round1(base * 2.5), heavy: true };
  }
  if (combo >= HEAVY_AT) {
    const heavyMoves: Record<FightStyle, AttackKind[]> = {
      boxer: ["uppercut", "hook", "uppercut"],
      kicker: ["kick", "kick", "uppercut"],
      brawler: ["kick", "uppercut", "hook"],
      ninja: ["kick", "hook", "kick", "uppercut"],
      heavy: ["hook", "uppercut", "hook"],
    };
    const list = heavyMoves[style];
    return { kind: list[n % list.length]!, dmg: round1(base * 1.5), heavy: true };
  }
  const lightMoves: Record<FightStyle, AttackKind[]> = {
    boxer: ["jab", "cross", "jab", "hook"],
    kicker: ["jab", "kick", "cross"],
    brawler: ["jab", "cross", "hook", "kick"],
    ninja: ["jab", "jab", "kick", "cross", "jab", "kick"],
    heavy: ["cross", "hook", "cross", "uppercut"],
  };
  const list = lightMoves[style];
  return { kind: list[n % list.length]!, dmg: round1(base), heavy: false };
}

export const round1 = (n: number) => Math.round(n * 10) / 10;

export const ATTACK_SHOUTS: Record<AttackKind, string[]> = {
  jab: ["POW!", "BIP!", "TAP!"],
  cross: ["BAM!", "WHAP!", "SMACK!"],
  hook: ["WHACK!", "THWACK!", "BOFF!"],
  kick: ["THUD!", "WHUMP!", "KRAK!"],
  uppercut: ["KAPOW!", "SOCK!", "BLAM!"],
  special: ["KA-BOOM!", "SUPER!", "ULTRA!"],
};

/* ── Arenas (ranked ladder) ─────────────────────────────────────── */

export type ArenaInfo = { id: number; name: string; min: number; blurb: string; accent: string };

export const ARENAS: ArenaInfo[] = [
  { id: 0, name: "Backyard Brawl", min: 0, blurb: "Plastic chairs, garden hose ropes. Every legend starts here.", accent: "#8a6d3b" },
  { id: 1, name: "Garage Gym", min: 150, blurb: "Oil stains and a borrowed punching bag.", accent: "#4b5563" },
  { id: 2, name: "Street Corner", min: 400, blurb: "A chalk ring and a crowd that heckles typos.", accent: "#0f766e" },
  { id: 3, name: "Ink Dojo", min: 750, blurb: "Silent masters. Brush-stroke precision.", accent: "#7c2d12" },
  { id: 4, name: "Steel Cage", min: 1200, blurb: "No escape. Only clean keystrokes.", accent: "#334155" },
  { id: 5, name: "Paper Colosseum", min: 1800, blurb: "Ten thousand doodles roaring your name.", accent: "#b45309" },
  { id: 6, name: "Hall of Legends", min: 2600, blurb: "Where the fastest fingers are carved in graphite.", accent: "#a21caf" },
];

export function arenaFor(trophies: number): ArenaInfo {
  let a = ARENAS[0]!;
  for (const x of ARENAS) if (trophies >= x.min) a = x;
  return a;
}

export function nextArena(trophies: number): ArenaInfo | null {
  return ARENAS.find((a) => a.min > trophies) ?? null;
}

/**
 * How hard the house CPU fights in each arena (index = arena id). Used when
 * no real opponent turns up in a ranked search, so the fallback bout is as
 * tough as the arena you've climbed to.
 */
export const ARENA_CPU: { wpm: number; accuracy: number }[] = [
  { wpm: 30, accuracy: 0.9 },    // Backyard Brawl
  { wpm: 40, accuracy: 0.92 },   // Garage Gym
  { wpm: 50, accuracy: 0.935 },  // Street Corner
  { wpm: 60, accuracy: 0.945 },  // Ink Dojo
  { wpm: 72, accuracy: 0.955 },  // Steel Cage
  { wpm: 85, accuracy: 0.965 },  // Paper Colosseum
  { wpm: 100, accuracy: 0.975 }, // Hall of Legends
];

export function arenaCpu(arenaId: number) {
  return ARENA_CPU[Math.max(0, Math.min(ARENA_CPU.length - 1, arenaId))]!;
}

/** Trophy change for a ranked bout. */
export function trophyDelta(outcome: "win" | "loss" | "draw", ko: boolean): number {
  if (outcome === "win") return 30 + (ko ? 6 : 0);
  if (outcome === "draw") return 4;
  return -18;
}

/* ── CPU opponents ─────────────────────────────────────────────── */

export type BotTier = { id: string; label: string; wpm: number; accuracy: number; blurb: string };

export const BOT_TIERS: BotTier[] = [
  { id: "rookie", label: "Rookie", wpm: 28, accuracy: 0.9, blurb: "Hunts and pecks." },
  { id: "brawler", label: "Brawler", wpm: 45, accuracy: 0.93, blurb: "Average hands, big heart." },
  { id: "veteran", label: "Veteran", wpm: 62, accuracy: 0.95, blurb: "Touch-types in their sleep." },
  { id: "champion", label: "Champion", wpm: 82, accuracy: 0.965, blurb: "Rarely misses." },
  { id: "legend", label: "Legend", wpm: 105, accuracy: 0.975, blurb: "Good luck." },
];

export const BOT_NAMES = [
  "Inkblot", "Scribbles", "Doodlebug", "Smudge", "Eraser Ed", "Graphite Gus",
  "Margin Max", "Crosshatch", "Pencil Pete", "Squiggle", "Blotto", "Sketchy Sam",
  "Lefty Lines", "Charcoal", "Stickler", "Nib", "Quill", "Tracer",
];

export const INK_COLORS = [
  { id: "red", hex: "#e63946", label: "Marker Red" },
  { id: "blue", hex: "#1d4ed8", label: "Ballpoint Blue" },
  { id: "green", hex: "#15803d", label: "Felt Green" },
  { id: "orange", hex: "#ea580c", label: "Crayon Orange" },
  { id: "purple", hex: "#7e22ce", label: "Gel Purple" },
  { id: "black", hex: "#1f2937", label: "Pencil Lead" },
] as const;

export const STYLES: { id: FightStyle; label: string; blurb: string }[] = [
  { id: "boxer", label: "Boxer", blurb: "Jabs, crosses and uppercuts." },
  { id: "kicker", label: "Kicker", blurb: "Long legs, longer reach." },
  { id: "brawler", label: "Brawler", blurb: "A bit of everything." },
  { id: "ninja", label: "Ninja", blurb: "Masked, quick, kicks from nowhere." },
  { id: "heavy", label: "Heavyweight", blurb: "Big belly, sledgehammer hooks." },
];
