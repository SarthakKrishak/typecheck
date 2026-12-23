import type { AttackKind, FightStyle, Side, Sport } from "../game/rules";

/* What happens in a bout, independent of how it is drawn. The 3D stage
   (src/arena/stage) loads lazily and renders whatever scene it is given;
   hits, sounds and timing keep working even while it is still loading. */

export type ImpactInfo = { by: Side; kind: AttackKind; dmg: number; heavy: boolean; ko: boolean };
export type ReleaseInfo = { by: Side; kind: AttackKind; heavy: boolean };
export type Corner = { color: string; style: FightStyle; name: string };

/** Seconds from key press to [release, impact]. Short: words land fast. */
const S = (r: number, i = r): [number, number] => [r / 1000, i / 1000];
const HAND = { jab: S(140), cross: S(170), hook: S(190), kick: S(220), uppercut: S(230), special: S(380) };
export const TIMING: Record<Sport, Record<AttackKind, [number, number]>> = {
  boxing: HAND,
  kungfu: { ...HAND, cross: S(160), kick: S(210) },
  fencing: { jab: S(150), cross: S(170), hook: S(200), kick: S(210), uppercut: S(210), special: S(330) },
  archery: { jab: S(75, 150), cross: S(120, 195), hook: S(110, 250), kick: S(120, 200), uppercut: S(200, 270), special: S(320, 410) },
};

/** The 3D side of a scene, attached once the stage has loaded. */
export interface SceneView {
  update(dt: number): void;
  attack?(by: Side, kind: AttackKind, release: number, impact: number): void;
  impact?(info: ImpactInfo): void;
  stumble?(by: Side, dmg: number, ko: boolean): void;
  flinch?(by: Side): void;
  win?(side: Side): void;
  reset?(): void;
  /** Colours, styles, sport or bench changed. */
  recast?(): void;
}
export interface Scene {
  readonly sport?: Sport;
  readonly width: number; readonly height: number;
  readonly kind: "bout" | "portrait";
  view: SceneView | null;
  /** Fractions of the picture covered by the interface: the action is framed in what is left. */
  safe: Safe;
  update(dtMs: number): void;
}
export type Safe = { top: number; right: number; bottom: number; left: number };
const OPEN: Safe = { top: 0, right: 0, bottom: 0, left: 0 };

export const other = (s: Side): Side => (s === "L" ? "R" : "L");

export class ArenaScene implements Scene {
  readonly kind = "bout";
  width = 960; height = 520;
  view: SceneView | null = null;
  safe = OPEN;
  keepClear(safe: Safe) { this.safe = safe; }
  venueAccent = "#8a6d3b";
  /** Arena number, 0-6: later arenas are grander. */
  tier = 0;
  sport: Sport = "boxing";
  excitement = 0.15;
  /** Set for the ring walk before a bout: milliseconds it should take. */
  introMs = 0;
  /** Progress of the ring walk, 0-1. */
  introAt = 0;
  private introEnd = 0; private waited = 0; private walking = false;
  corners: Record<Side, Corner>;
  bench: Record<Side, Corner | null> = { L: null, R: null };
  down: Record<Side, boolean> = { L: false, R: false };
  winner: Side | null = null;
  onImpact?: (info: ImpactInfo) => void;
  onStumble?: (by: Side) => void;
  onRelease?: (info: ReleaseInfo) => void;
  private jobs: { at: number; fn: () => void }[] = [];
  private now = 0;

  constructor(o: { leftColor?: string; rightColor?: string; width?: number; height?: number } = {}) {
    this.corners = { L: { color: o.leftColor ?? "#e63946", style: "boxer", name: "" }, R: { color: o.rightColor ?? "#1d4ed8", style: "boxer", name: "" } };
    this.width = o.width ?? this.width; this.height = o.height ?? this.height;
  }
  setColors(l: string, r: string) { if (this.corners.L.color === l && this.corners.R.color === r) return; this.corners.L.color = l; this.corners.R.color = r; this.view?.recast?.(); }
  setStyles(l: FightStyle, r: FightStyle) { if (this.corners.L.style === l && this.corners.R.style === r) return; this.corners.L.style = l; this.corners.R.style = r; this.view?.recast?.(); }
  setNames(l: string, r: string) { this.corners.L.name = l.trim(); this.corners.R.name = r.trim(); }
  setBench(side: Side, p: Corner | null) { this.bench[side] = p; this.view?.recast?.(); }
  setSport(sport: Sport) { if (this.sport !== sport) { this.sport = sport; this.view?.recast?.(); } this.reset(); }
  reset() { this.jobs = []; this.down = { L: false, R: false }; this.winner = null; this.excitement = 0.2; this.view?.reset?.(); }

  /** Ring walk from now until `endAt` (performance.now() time). */
  startIntro(endAt: number) { this.introEnd = endAt; this.introMs = Math.max(1, endAt - performance.now()); this.introAt = 0; this.waited = 0; this.walking = false; }
  endIntro() { this.introMs = 0; this.introAt = 1; }
  private walkIn(dtMs: number) {
    // Hold the entrance until the picture is ready (within reason), so nobody misses their own.
    this.waited += dtMs;
    if (!this.view && this.waited < 4500) return;
    const left = this.introEnd - performance.now();
    if (!this.walking) { this.walking = true; this.introMs = Math.max(1, left); }
    this.introAt = left <= dtMs ? 1 : this.introAt + (1 - this.introAt) * (dtMs / left);
  }

  private after(s: number, fn: () => void) { this.jobs.push({ at: this.now + s, fn }); }
  private heat(x: number) { this.excitement = Math.min(1, this.excitement + x); }
  private celebrate(side: Side) { this.after(0.7, () => { this.winner = side; this.view?.win?.(side); }); }

  attack(by: Side, kind: AttackKind, dmg: number, heavy: boolean, opts: { ko?: boolean } = {}) {
    if (this.down.L || this.down.R) return;
    const [release, impact] = TIMING[this.sport][kind], ko = !!opts.ko, foe = other(by);
    this.view?.attack?.(by, kind, release, impact);
    if (this.sport === "archery") this.after(release, () => { if (!this.down[by] && !this.down[foe]) this.onRelease?.({ by, kind, heavy }); });
    this.after(impact, () => {
      if (this.down[foe]) return;
      const big = kind === "special" || ko, info = { by, kind, dmg, heavy, ko };
      this.view?.impact?.(info);
      this.heat(big ? 0.6 : heavy ? 0.3 : 0.1);
      if (ko) { this.down[foe] = true; this.excitement = 1; this.celebrate(by); }
      this.onImpact?.(info);
    });
  }
  stumble(by: Side, dmg: number, opts: { ko?: boolean } = {}) {
    if (this.down[by]) return;
    this.view?.stumble?.(by, dmg, !!opts.ko);
    if (opts.ko) { this.down[by] = true; this.excitement = 1; this.celebrate(other(by)); } else this.heat(0.08);
    this.onStumble?.(by);
  }
  flinch(by: Side) { if (!this.down[by]) this.view?.flinch?.(by); }
  decision(winner: Side | null) {
    if (winner) { this.winner = winner; this.excitement = 1; this.view?.win?.(winner); } else this.excitement = 0.8;
  }
  update(dtMs: number) {
    const dt = Math.min(dtMs, 50) / 1000;
    if (this.introMs) this.walkIn(dtMs);
    this.now += dt;
    if (this.jobs.length) {
      const due = this.jobs.filter((j) => j.at <= this.now);
      if (due.length) { this.jobs = this.jobs.filter((j) => j.at > this.now); due.forEach((j) => j.fn()); }
    }
    this.excitement = Math.max(0.12, this.excitement - dt * 0.18);
    this.view?.update(dt);
  }
}

type Entrant = { name: string; color: string; style: FightStyle };
/** Everything a bout needs on screen, from the entrance to the final bell. */
export function boutScene(o: { left: Entrant; right: Entrant; sport: Sport; venue: { id: number; accent: string }; bench?: Record<Side, Corner | null>; introUntil?: number }): ArenaScene {
  const s = new ArenaScene({ leftColor: o.left.color, rightColor: o.right.color });
  s.corners.L.style = o.left.style; s.corners.R.style = o.right.style;
  s.setNames(o.left.name, o.right.name);
  s.sport = o.sport; s.tier = o.venue.id; s.venueAccent = o.venue.accent;
  if (o.bench) s.bench = o.bench;
  if (o.introUntil) s.startIntro(o.introUntil);
  return s;
}

/** One fighter on their own, ready to be admired (lobby). */
export class PortraitScene implements Scene {
  readonly kind = "portrait";
  width: number; height: number;
  safe = OPEN;
  keepClear(safe: Safe) { this.safe = safe; }
  view: SceneView | null = null;
  color: string; style: FightStyle; sport: Sport; accent = "#c9a15a";
  /** Their next boxing bout is in the big arena. */
  grand = false;
  constructor(o: { color: string; style?: FightStyle; sport?: Sport; width?: number; height?: number }) {
    this.color = o.color; this.style = o.style ?? "boxer"; this.sport = o.sport ?? "boxing";
    this.width = o.width ?? 520; this.height = o.height ?? 640;
  }
  set(p: { color?: string; style?: FightStyle; sport?: Sport; grand?: boolean }) {
    if (p.grand != null) this.grand = p.grand;
    const same = (p.color ?? this.color) === this.color && (p.style ?? this.style) === this.style && (p.sport ?? this.sport) === this.sport;
    if (same) return;
    Object.assign(this, p);
    this.view?.recast?.();
  }
  update(dtMs: number) { this.view?.update(Math.min(dtMs, 50) / 1000); }
}

/** Ring-walk shots, as fractions of the intro: left fighter, right fighter, face-off. */
export const INTRO = { left: 0.36, right: 0.72 };
export const introShot = (k: number): "L" | "R" | "both" => (k < INTRO.left ? "L" : k < INTRO.right ? "R" : "both");
