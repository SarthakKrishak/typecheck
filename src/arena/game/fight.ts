import {
  MAX_HP, MISS_SELF_DAMAGE, round1, wordAttack,
  type AttackKind, type BotTier, type FightStyle, type Side,
} from "./rules";

/* ═══════════════════════════════════════════════════════════════════
   Fight engine.
   Health is DERIVED from cumulative counters, never from events:
     hp(L) = MAX_HP − dealt(R) − self(L)
   so a dropped / duplicated network message can never desync health.
   The local player is always side L; the opponent (CPU or remote) is R.
   ═══════════════════════════════════════════════════════════════════ */

export type Act = AttackKind | "miss" | null;

/** What each side publishes about itself (cumulative). */
export type Snapshot = {
  dealt: number;
  self: number;
  combo: number;
  wpm: number;
  acc: number;
  act: Act;
  heavy: boolean;
  seq: number;
};

export type FightEvents = {
  attack: (by: Side, kind: AttackKind, dmg: number, heavy: boolean, ko: boolean) => void;
  stumble: (by: Side, dmg: number, ko: boolean) => void;
  flinch: (by: Side) => void;
  change: () => void;
};

export type Outcome = { winner: Side | null; reason: "ko" | "time" | "forfeit" };

/** WPM is measured over at least 4 s, so the first word can't read as 200 WPM. */
const MIN_WPM_WINDOW_MIN = 4 / 60;

export const emptySnapshot = (): Snapshot => ({ dealt: 0, self: 0, combo: 0, wpm: 0, acc: 100, act: null, heavy: false, seq: 0 });

export class FightEngine {
  readonly words: string[];
  readonly style: FightStyle;
  me: Snapshot = emptySnapshot();
  opp: Snapshot = emptySnapshot();
  maxCombo = 0;
  cleanWords = 0;
  wordsDone = 0;
  correctChars = 0;
  keystrokes = 0;
  wrongKeys = 0;
  startedAt = 0;
  outcome: Outcome | null = null;
  /** Local view says someone is down, awaiting authority (net mode). */
  localKo: Side | null = null;
  private hits = 0;
  private wordDirty = false;
  private ev: FightEvents;
  /** Publishes the local snapshot (network) — optional. */
  publish?: (s: Snapshot) => void;

  constructor(opts: { words: string[]; style: FightStyle; events: FightEvents }) {
    this.words = opts.words;
    this.style = opts.style;
    this.ev = opts.events;
  }

  get hpL() { return Math.max(0, MAX_HP - this.opp.dealt - this.me.self); }
  get hpR() { return Math.max(0, MAX_HP - this.me.dealt - this.opp.self); }
  get over() { return !!this.outcome || !!this.localKo; }

  start(at: number) { this.startedAt = at; }

  elapsedMin(now = performance.now()) {
    return Math.max(MIN_WPM_WINDOW_MIN, (now - this.startedAt) / 60000);
  }

  wpm(now = performance.now()) {
    return Math.round((this.correctChars / 5) / this.elapsedMin(now));
  }

  accuracy() {
    return this.keystrokes ? Math.round(((this.keystrokes - this.wrongKeys) / this.keystrokes) * 1000) / 10 : 100;
  }

  /** One keystroke inside the current word. */
  key(correct: boolean) {
    if (this.over) return;
    this.keystrokes++;
    if (!correct) {
      this.wrongKeys++;
      this.wordDirty = true;
      if (this.me.combo > 0) {
        this.me.combo = 0;
        this.ev.change();
      }
      this.ev.flinch("L");
    }
  }

  /** A word was submitted with space. */
  submit(word: string, typed: string) {
    if (this.over) return;
    this.wordsDone++;
    this.keystrokes++; // the space
    const clean = typed === word;
    if (clean) {
      this.correctChars += word.length + 1;
      if (this.wordDirty) this.me.combo = 0;
      this.me.combo++;
      if (!this.wordDirty) this.cleanWords++;
      this.maxCombo = Math.max(this.maxCombo, this.me.combo);
      const a = wordAttack(word, this.me.combo, this.style, this.hits++);
      this.me.dealt = round1(this.me.dealt + a.dmg);
      this.me.act = a.kind;
      this.me.heavy = a.heavy;
      const ko = this.hpR <= 0;
      if (ko) this.localKo = "R";
      this.ev.attack("L", a.kind, a.dmg, a.heavy, ko);
    } else {
      this.wrongKeys++;
      this.me.combo = 0;
      this.me.self = round1(this.me.self + MISS_SELF_DAMAGE);
      this.me.act = "miss";
      this.me.heavy = false;
      const ko = this.hpL <= 0;
      if (ko) this.localKo = "L";
      this.ev.stumble("L", MISS_SELF_DAMAGE, ko);
    }
    this.wordDirty = false;
    this.pushMe();
  }

  pushMe() {
    this.me.wpm = this.wpm();
    this.me.acc = this.accuracy();
    this.me.seq++;
    this.publish?.({ ...this.me });
    this.ev.change();
  }

  /** Apply the opponent's latest cumulative snapshot. */
  applyOpp(s: Snapshot) {
    this.applySide("R", s);
  }

  /**
   * Apply a remote snapshot for either side. Side L is only ever remote when
   * spectating (a tag-team partner's bout); otherwise L is typed locally.
   */
  applySide(side: Side, s: Snapshot) {
    const cur = side === "L" ? this.me : this.opp;
    if (s.seq <= cur.seq && s.seq !== 0) return;
    const next = { ...s, dealt: Math.max(cur.dealt, s.dealt), self: Math.max(cur.self, s.self) };
    if (side === "L") { this.me = next; this.maxCombo = Math.max(this.maxCombo, next.combo); }
    else this.opp = next;
    if (this.outcome) { this.ev.change(); return; }
    const other: Side = side === "L" ? "R" : "L";
    const dDealt = next.dealt - cur.dealt;
    const dSelf = next.self - cur.self;
    if (dDealt > 0 && !this.localKo) {
      const kind: AttackKind = s.act && s.act !== "miss" ? s.act : "jab";
      const ko = (other === "L" ? this.hpL : this.hpR) <= 0;
      if (ko) this.localKo = other;
      this.ev.attack(side, kind, dDealt, s.heavy, ko);
    }
    if (dSelf > 0 && !this.localKo) {
      const ko = (side === "L" ? this.hpL : this.hpR) <= 0;
      if (ko) this.localKo = side;
      this.ev.stumble(side, dSelf, ko);
    }
    this.ev.change();
  }

  /** Who is ahead on points (for a time decision). */
  leader(): Side | null {
    const l = this.hpL, r = this.hpR;
    if (Math.abs(l - r) < 0.05) return null;
    return l > r ? "L" : "R";
  }
}

/* ── CPU opponent ──────────────────────────────────────────────── */

/**
 * Simulates a typist at a given WPM/accuracy on the same word list and
 * publishes cumulative snapshots exactly like a remote player would.
 */
export class BotTypist {
  private snap: Snapshot = emptySnapshot();
  private idx = 0;
  private nextAt = 0;
  private hits = 0;
  private dirty = false;
  private correctChars = 0;
  private keys = 0;
  private wrong = 0;
  private startedAt = 0;
  private words: string[];
  private wpmTarget: number;
  private accuracy: number;
  private style: FightStyle;
  onSnapshot: (s: Snapshot) => void = () => {};

  constructor(opts: { words: string[]; wpm: number; accuracy: number; style: FightStyle }) {
    this.words = opts.words;
    this.wpmTarget = opts.wpm;
    this.accuracy = opts.accuracy;
    this.style = opts.style;
  }

  start(at: number) {
    this.startedAt = at;
    this.nextAt = at + 450 + Math.random() * 500; // reaction time
  }

  private wordTime(word: string) {
    // ms for (len + space) chars at target WPM, with human-ish jitter.
    const base = ((word.length + 1) * 60000) / (this.wpmTarget * 5);
    return base * (0.72 + Math.random() * 0.6);
  }

  tick(now: number) {
    if (!this.startedAt || now < this.nextAt) return;
    const word = this.words[this.idx % this.words.length]!;
    this.idx++;
    const pTypo = 1 - Math.pow(this.accuracy, word.length + 1);
    const typo = Math.random() < pTypo;
    let extra = 0;
    this.keys += word.length + 1;
    if (typo) {
      this.wrong++;
      this.dirty = true;
      if (Math.random() < 0.6) {
        extra = 250 + Math.random() * 300; // noticed and fixed it
        this.keys += 2;
      } else {
        // Submitted it wrong → trips.
        this.snap.combo = 0;
        this.snap.self = round1(this.snap.self + MISS_SELF_DAMAGE);
        this.snap.act = "miss";
        this.snap.heavy = false;
        this.dirty = false;
        this.emit(now);
        this.nextAt = now + this.wordTime(word) + 200;
        return;
      }
    }
    if (this.dirty) this.snap.combo = 0;
    this.snap.combo++;
    this.dirty = false;
    this.correctChars += word.length + 1;
    const a = wordAttack(word, this.snap.combo, this.style, this.hits++);
    this.snap.dealt = round1(this.snap.dealt + a.dmg);
    this.snap.act = a.kind;
    this.snap.heavy = a.heavy;
    this.emit(now);
    this.nextAt = now + this.wordTime(word) + extra;
  }

  private emit(now: number) {
    const min = Math.max(MIN_WPM_WINDOW_MIN, (now - this.startedAt) / 60000);
    this.snap.wpm = Math.round(this.correctChars / 5 / min);
    this.snap.acc = this.keys ? Math.round(((this.keys - this.wrong) / this.keys) * 1000) / 10 : 100;
    this.snap.seq++;
    this.onSnapshot({ ...this.snap });
  }
}

export function botFor(tier: BotTier, jitter = 0): { wpm: number; accuracy: number } {
  return { wpm: Math.max(15, tier.wpm + jitter), accuracy: tier.accuracy };
}
