import { circle, line, INK, PAPER, type Pen } from "./sketch";
import type { AttackKind, FightStyle, Sport } from "../game/rules";

/* ═══════════════════════════════════════════════════════════════════
   Stickman — a 2D skeleton driven by joint angles.
   Local space: hip at origin, +x = toward the opponent, y down.
   Angles: 0 = hanging straight down, +π/2 = pointing forward, π = up.
   Upper limbs/thighs are world-relative; forearms/shins are relative.
   ═══════════════════════════════════════════════════════════════════ */

export type Pose = {
  x: number; air: number; rot: number;
  lean: number; head: number;
  fa: number; fe: number; ra: number; re: number;
  fl: number; fk: number; rl: number; rk: number;
};

const KEYS: (keyof Pose)[] = ["x", "air", "rot", "lean", "head", "fa", "fe", "ra", "re", "fl", "fk", "rl", "rk"];

export const GUARD: Pose = {
  x: 0, air: 0, rot: 0, lean: 0.12, head: 0.05,
  fa: 0.55, fe: 2.35, ra: 0.25, re: 2.65,
  fl: 0.38, fk: -0.3, rl: -0.32, rk: -0.25,
};
const P = (o: Partial<Pose>): Pose => ({ ...GUARD, ...o });

export const POSES = {
  guard: GUARD,
  guardLow: P({ lean: 0.16, fl: 0.46, fk: -0.5, rl: -0.4, rk: -0.42, fa: 0.6, ra: 0.3 }),
  windup: P({ lean: 0.04, x: -4, fa: 0.4, fe: 2.4 }),
  jab: P({ lean: 0.24, x: 13, fa: 1.62, fe: -0.04, fl: 0.5, fk: -0.22, rl: -0.45, rk: -0.15 }),
  crossWind: P({ lean: -0.04, x: -3, ra: -0.25, re: 2.5 }),
  cross: P({ lean: 0.4, x: 17, head: 0.1, fa: 0.35, fe: 2.5, ra: 1.55, re: 0.02, fl: 0.52, fk: -0.35, rl: -0.62, rk: -0.1 }),
  hookWind: P({ lean: -0.08, x: -3, fa: 0.15, fe: 2.5 }),
  hook: P({ lean: 0.34, x: 15, fa: 1.45, fe: 0.95, ra: 0.45, re: 2.4, fl: 0.48, fk: -0.3, rl: -0.5, rk: -0.2 }),
  kickChamber: P({ lean: -0.12, fl: 1.3, fk: -1.85, rl: -0.06, rk: -0.05, fa: 0.8, fe: 2.0, ra: -0.2, re: 2.2 }),
  kick: P({ lean: -0.36, x: 13, head: -0.1, fl: 1.85, fk: 0, rl: -0.12, rk: 0, fa: 0.9, fe: 1.9, ra: -0.5, re: 1.3 }),
  upperWind: P({ lean: 0.18, fl: 0.65, fk: -0.85, rl: -0.3, rk: -0.75, ra: 0.1, re: 1.0 }),
  uppercut: P({ lean: -0.05, air: 12, x: 14, ra: 2.45, re: 0.45, fa: 0.6, fe: 2.3, fl: 0.25, fk: -0.1, rl: -0.4, rk: -0.7 }),
  specialCrouch: P({ lean: 0.35, fl: 0.75, fk: -1.2, rl: -0.25, rk: -1.0, fa: -0.6, fe: 0.8, ra: -0.9, re: 0.6 }),
  specialFly: P({ air: 40, x: 30, lean: -0.55, fl: 1.75, fk: 0, rl: 0.9, rk: -2.0, fa: -0.9, fe: 0.5, ra: 2.4, re: 0.3, head: 0.1 }),
  specialLand: P({ x: 14, lean: 0.25, fl: 0.6, fk: -0.9, rl: -0.4, rk: -0.8 }),
  hit: P({ lean: -0.42, head: -0.45, x: -11, fa: 0.3, fe: 1.2, ra: -0.3, re: 1.5, fl: 0.2, fk: -0.3, rl: -0.5, rk: -0.2 }),
  hitHeavy: P({ lean: -0.72, head: -0.6, x: -28, air: 8, fa: -0.8, fe: 0.4, ra: -1.2, re: 0.3, fl: 0.65, fk: -0.3, rl: -0.2, rk: -0.3 }),
  flinch: P({ lean: 0.3, head: 0.25, x: -3, fa: 0.9, fe: 1.6 }),
  stumble: P({ lean: 0.78, head: 0.5, x: 5, fa: 1.9, fe: 0.3, ra: -1.0, re: 0.8, fl: -0.1, fk: -0.6, rl: 0.35, rk: -0.3 }),
  stumble2: P({ lean: 0.5, head: 0.3, x: 2, fa: 2.4, fe: 0.4, ra: -1.4, re: 0.5, fl: 0.25, fk: -0.2, rl: -0.1, rk: -0.4 }),
  fall: P({ rot: -0.7, air: 14, x: -40, lean: -0.2, head: -0.5, fa: 2.2, fe: 0.6, ra: 2.6, re: 0.3, fl: 0.5, fk: -0.4, rl: 0.2, rk: -0.3 }),
  lying: P({ rot: -1.55, air: 0, x: -58, lean: 0, head: -0.3, fa: 2.5, fe: 0.5, ra: 2.9, re: 0.4, fl: 0.15, fk: -0.25, rl: -0.05, rk: -0.15 }),
  lyingBounce: P({ rot: -1.45, air: 6, x: -56, lean: 0, head: -0.4, fa: 2.3, fe: 0.7, ra: 2.7, re: 0.6, fl: 0.25, fk: -0.4, rl: 0.05, rk: -0.3 }),
  victory: P({ lean: -0.1, head: -0.25, fa: 2.9, fe: 0.15, ra: 3.4, re: -0.2, fl: 0.3, fk: -0.15, rl: -0.3, rk: -0.15 }),
  victory2: P({ lean: -0.05, head: -0.15, air: 10, fa: 2.7, fe: 0.5, ra: 3.2, re: 0.2, fl: 0.45, fk: -0.6, rl: -0.2, rk: -0.7 }),
  taunt: P({ lean: -0.15, head: -0.2, fa: 1.3, fe: 1.8, ra: 0.4, re: 2.5 }),
};

type Ease = "out" | "in" | "inout" | "lin";
type Frame = { pose: Pose; dur: number; ease?: Ease };
export type Clip = { frames: Frame[]; impactAt?: number; hold?: boolean };

const ease = (e: Ease | undefined, k: number) => {
  switch (e) {
    case "in": return k * k * k;
    case "lin": return k;
    case "inout": return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    default: return 1 - Math.pow(1 - k, 3);
  }
};

export function lerpPose(a: Pose, b: Pose, k: number): Pose {
  const o = {} as Pose;
  for (const key of KEYS) o[key] = a[key] + (b[key] - a[key]) * k;
  return o;
}

const f = (pose: Pose, dur: number, e?: Ease): Frame => ({ pose, dur, ease: e });

export const CLIPS: Record<string, Clip> = {
  jab: { frames: [f(POSES.windup, 60), f(POSES.jab, 80), f(POSES.jab, 70)], impactAt: 140 },
  cross: { frames: [f(POSES.crossWind, 80), f(POSES.cross, 90), f(POSES.cross, 90)], impactAt: 170 },
  hook: { frames: [f(POSES.hookWind, 90), f(POSES.hook, 100), f(POSES.hook, 90)], impactAt: 190 },
  kick: { frames: [f(POSES.kickChamber, 110), f(POSES.kick, 110), f(POSES.kick, 100), f(POSES.kickChamber, 110)], impactAt: 220 },
  uppercut: { frames: [f(POSES.upperWind, 120), f(POSES.uppercut, 110), f(POSES.uppercut, 120)], impactAt: 230 },
  special: {
    frames: [f(POSES.specialCrouch, 170, "inout"), f(POSES.specialFly, 210), f(POSES.specialFly, 130), f(POSES.specialLand, 220, "in"), f(POSES.guardLow, 160)],
    impactAt: 380,
  },
  hit: { frames: [f(POSES.hit, 80), f(POSES.hit, 90)] },
  hitHeavy: { frames: [f(POSES.hitHeavy, 110), f(POSES.hitHeavy, 140), f(POSES.hit, 160, "inout")] },
  flinch: { frames: [f(POSES.flinch, 70), f(POSES.guard, 90)] },
  stumble: { frames: [f(POSES.stumble, 140), f(POSES.stumble2, 160, "inout"), f(POSES.stumble, 140, "inout")] },
  ko: {
    frames: [f(POSES.hitHeavy, 110), f(POSES.fall, 240, "lin"), f(POSES.lying, 260, "in"), f(POSES.lyingBounce, 110), f(POSES.lying, 150, "in")],
    hold: true,
  },
  victory: { frames: [f(POSES.taunt, 260), f(POSES.victory, 260)], hold: true },
  shadow1: { frames: [f(POSES.windup, 70), f(POSES.jab, 90), f(POSES.guard, 90), f(POSES.crossWind, 70), f(POSES.cross, 90), f(POSES.cross, 80)] },
};

/* ── Kung Fu: low stance, open front palm, high kicks ───────────── */
const KF = {
  guard: P({ lean: 0.08, fa: 1.15, fe: 0.95, ra: 0.2, re: 2.6, fl: 0.6, fk: -0.7, rl: -0.6, rk: -0.6 }),
  guardLow: P({ lean: 0.1, fa: 1.2, fe: 0.85, ra: 0.25, re: 2.55, fl: 0.66, fk: -0.85, rl: -0.66, rk: -0.75 }),
  palm: P({ lean: 0.22, x: 15, fa: 1.6, fe: -0.1, ra: -0.1, re: 2.6, fl: 0.62, fk: -0.45, rl: -0.62, rk: -0.2 }),
  highKick: P({ lean: -0.45, x: 10, fl: 2.25, fk: 0, rl: -0.05, rk: 0, fa: 1.0, fe: 1.4, ra: -0.6, re: 1.6, head: -0.1 }),
};

/* ── Fencing: en garde, thrust, lunge, parry, flèche ────────────── */
const FN = {
  guard: P({ lean: 0.04, head: 0, fa: 1.2, fe: 0.3, ra: -1.9, re: -0.9, fl: 0.6, fk: -0.5, rl: -0.6, rk: -0.35 }),
  guardLow: P({ lean: 0.06, fa: 1.22, fe: 0.28, ra: -1.9, re: -0.85, fl: 0.68, fk: -0.7, rl: -0.66, rk: -0.55 }),
  advance: P({ x: 8, lean: 0.06, fa: 1.25, fe: 0.25, ra: -1.9, re: -0.9, fl: 0.75, fk: -0.4, rl: -0.5, rk: -0.5 }),
  thrust: P({ x: 24, lean: 0.14, fa: 1.57, fe: -0.02, ra: -1.8, re: -1.0, fl: 0.8, fk: -0.6, rl: -0.75, rk: -0.1 }),
  lunge: P({ x: 42, lean: 0.24, head: 0.05, fa: 1.57, fe: -0.02, ra: -1.25, re: 0.15, fl: 1.1, fk: -1.05, rl: -1.0, rk: 0 }),
  parry: P({ x: -4, lean: -0.05, fa: 1.0, fe: 1.1, ra: -1.9, re: -0.9 }),
  flecheRun: P({ x: 52, air: 14, lean: 0.5, fa: 1.57, fe: -0.02, ra: -1.0, re: 0.4, fl: 0.9, fk: -0.4, rl: -0.4, rk: -1.3 }),
  flecheHit: P({ x: 80, air: 4, lean: 0.4, fa: 1.57, fe: -0.02, ra: -1.2, re: 0.3, fl: -0.3, fk: -0.9, rl: 0.6, rk: -0.3 }),
};

/** Moves that look different per sport (anything missing falls back to boxing). */
const SPORT_CLIPS: Record<Sport, Partial<Record<AttackKind, Clip>>> = {
  boxing: {},
  kungfu: {
    jab: { frames: [f(POSES.windup, 60), f(KF.palm, 80), f(KF.palm, 80)], impactAt: 140 },
    cross: { frames: [f(POSES.crossWind, 70), f(KF.palm, 90), f(KF.palm, 90)], impactAt: 160 },
    kick: { frames: [f(POSES.kickChamber, 100), f(KF.highKick, 110), f(KF.highKick, 110), f(POSES.kickChamber, 110)], impactAt: 210 },
  },
  fencing: {
    jab: { frames: [f(FN.advance, 70), f(FN.thrust, 80), f(FN.thrust, 90)], impactAt: 150 },
    cross: { frames: [f(FN.parry, 80), f(FN.thrust, 90), f(FN.thrust, 90)], impactAt: 170 },
    hook: { frames: [f(FN.parry, 90), f(FN.lunge, 110), f(FN.lunge, 100), f(FN.advance, 120)], impactAt: 200 },
    kick: { frames: [f(FN.advance, 90), f(FN.lunge, 120), f(FN.lunge, 110), f(FN.advance, 130)], impactAt: 210 },
    uppercut: { frames: [f(FN.parry, 100), f(FN.lunge, 110), f(FN.lunge, 120), f(FN.advance, 120)], impactAt: 210 },
    special: {
      frames: [f(FN.advance, 140, "inout"), f(FN.flecheRun, 180), f(FN.flecheHit, 150), f(FN.flecheHit, 120), f(FN.advance, 260, "inout")],
      impactAt: 330,
    },
  },
};

export function attackClip(kind: AttackKind, sport: Sport = "boxing"): Clip {
  return SPORT_CLIPS[sport][kind] ?? CLIPS[kind] ?? CLIPS.jab!;
}

const GUARDS: Record<Sport, { guard: Pose; guardLow: Pose }> = {
  boxing: { guard: POSES.guard, guardLow: POSES.guardLow },
  kungfu: { guard: KF.guard, guardLow: KF.guardLow },
  fencing: { guard: FN.guard, guardLow: FN.guardLow },
};

/* ── Skeleton solve ─────────────────────────────────────────────── */

const T = 36, U = 21, F = 20, TH = 27, SH = 27, N = 4, HR = 11;
type Pt = { x: number; y: number };
export type Skeleton = {
  hip: Pt; neck: Pt; sh: Pt; head: Pt;
  fe: Pt; fh: Pt; re: Pt; rh: Pt;
  fk: Pt; ff: Pt; rk: Pt; rf: Pt;
  rot: number;
};

const dir = (a: number): Pt => ({ x: Math.sin(a), y: Math.cos(a) });
const add = (p: Pt, d: Pt, s: number): Pt => ({ x: p.x + d.x * s, y: p.y + d.y * s });

export function solve(p: Pose): Skeleton {
  const hip = { x: 0, y: 0 };
  const sl = Math.sin(p.lean), cl = Math.cos(p.lean);
  const neck = { x: sl * T, y: -cl * T };
  const sh = { x: sl * T * 0.9, y: -cl * T * 0.9 };
  const ha = p.lean + p.head;
  const head = { x: neck.x + Math.sin(ha) * (N + HR), y: neck.y - Math.cos(ha) * (N + HR) };
  const fe = add(sh, dir(p.fa), U);
  const fh = add(fe, dir(p.fa + p.fe), F);
  const re = add(sh, dir(p.ra), U);
  const rh = add(re, dir(p.ra + p.re), F);
  const fk = add(hip, dir(p.fl), TH);
  const ff = add(fk, dir(p.fl + p.fk), SH);
  const rk = add(hip, dir(p.rl), TH);
  const rf = add(rk, dir(p.rl + p.rk), SH);
  const s: Skeleton = { hip, neck, sh, head, fe, fh, re, rh, fk, ff, rk, rf, rot: p.rot };
  const pts: Pt[] = [hip, neck, sh, head, fe, fh, re, rh, fk, ff, rk, rf];
  if (p.rot) {
    const c = Math.cos(p.rot), si = Math.sin(p.rot);
    for (const q of pts) {
      const x = q.x * c - q.y * si;
      const y = q.x * si + q.y * c;
      q.x = x; q.y = y;
    }
  }
  // Auto-ground: the lowest body point rests on the floor (y = 0).
  const maxY = Math.max(ff.y, rf.y, head.y + HR, hip.y + 2, neck.y + 2, fh.y, rh.y, fk.y, rk.y);
  const dy = -maxY - p.air;
  for (const q of pts) { q.x += p.x; q.y += dy; }
  return s;
}

/* ── Fighter ───────────────────────────────────────────────────── */

export type Expression = "normal" | "hurt" | "ko" | "happy" | "focus";

export class Fighter {
  facing: 1 | -1;
  homeX: number;
  scale: number;
  color: string;
  style: FightStyle = "brawler";
  /** Changes gear (gloves / fists / épée), stance and moves. */
  sport: Sport = "boxing";
  pose: Pose = { ...GUARD };
  expression: Expression = "normal";
  seed: number;
  private clip: Clip | null = null;
  private from: Pose = { ...GUARD };
  private seg = 0;
  private segT = 0;
  private held = false;
  private blendFrom: Pose | null = null;
  private blendT = 1;
  private exprTimer = 0;
  private phase: number;
  victoryMode = false;

  constructor(opts: { facing: 1 | -1; homeX: number; scale: number; color: string; seed: number }) {
    this.facing = opts.facing;
    this.homeX = opts.homeX;
    this.scale = opts.scale;
    this.color = opts.color;
    this.seed = opts.seed;
    this.phase = (opts.seed % 7) * 0.37;
  }

  get busy() { return !!this.clip && !this.held; }
  get down() { return this.held && !this.victoryMode; }

  play(clip: Clip) {
    if (this.held) return; // KO'd or celebrating — locked
    this.clip = clip;
    this.from = { ...this.pose };
    this.seg = 0;
    this.segT = 0;
  }

  setExpression(e: Expression, ms = 500) {
    this.expression = e;
    this.exprTimer = ms;
  }

  knockOut() {
    this.held = false;
    this.victoryMode = false;
    this.play(CLIPS.ko!);
    this.expression = "ko";
    this.exprTimer = Infinity;
  }

  celebrate() {
    this.held = false;
    this.victoryMode = true;
    this.play(CLIPS.victory!);
    this.expression = "happy";
    this.exprTimer = Infinity;
  }

  reset() {
    this.clip = null;
    this.held = false;
    this.victoryMode = false;
    this.pose = { ...GUARD };
    this.blendFrom = null;
    this.blendT = 1;
    this.expression = "normal";
    this.exprTimer = 0;
  }

  private idlePose(t: number): Pose {
    const k = (Math.sin((t + this.phase) * Math.PI * 2 * 1.5) + 1) / 2;
    const g = GUARDS[this.sport];
    const p = lerpPose(g.guard, g.guardLow, k);
    p.x += Math.sin((t + this.phase) * Math.PI * 2 * 0.45) * 3;
    return p;
  }

  update(dtMs: number, t: number) {
    if (this.exprTimer !== Infinity) {
      this.exprTimer -= dtMs;
      if (this.exprTimer <= 0 && this.expression !== "normal") this.expression = "normal";
    }
    if (this.held) {
      if (this.victoryMode) {
        const k = (Math.sin(t * Math.PI * 2 * 1.6) + 1) / 2;
        this.pose = lerpPose(POSES.victory, POSES.victory2, k);
      }
      return;
    }
    if (this.clip) {
      this.segT += dtMs;
      let frame = this.clip.frames[this.seg]!;
      while (this.segT >= frame.dur) {
        this.segT -= frame.dur;
        this.from = frame.pose;
        this.seg++;
        if (this.seg >= this.clip.frames.length) {
          const hold = this.clip.hold;
          this.pose = { ...frame.pose };
          if (hold) {
            this.held = true;
            this.clip = null;
            return;
          }
          this.clip = null;
          this.blendFrom = { ...this.pose };
          this.blendT = 0;
          break;
        }
        frame = this.clip.frames[this.seg]!;
      }
      if (this.clip) {
        const fr = this.clip.frames[this.seg]!;
        this.pose = lerpPose(this.from, fr.pose, ease(fr.ease, Math.min(1, this.segT / fr.dur)));
        return;
      }
    }
    const idle = this.idlePose(t);
    if (this.blendFrom && this.blendT < 1) {
      this.blendT = Math.min(1, this.blendT + dtMs / 200);
      this.pose = lerpPose(this.blendFrom, idle, ease("inout", this.blendT));
    } else {
      this.blendFrom = null;
      this.pose = idle;
    }
  }

  /** World position of a skeleton point. */
  world(groundY: number, q: Pt): Pt {
    return { x: this.homeX + this.facing * q.x * this.scale, y: groundY + q.y * this.scale };
  }

  skeleton() { return solve(this.pose); }

  draw(pen: Pen, groundY: number, t: number) {
    const { ctx } = pen;
    const s = solve(this.pose);
    // Ground shadow
    ctx.save();
    const hipW = this.world(groundY, s.hip);
    const lift = Math.max(0, groundY - Math.max(this.world(groundY, s.ff).y, this.world(groundY, s.rf).y));
    ctx.globalAlpha = Math.max(0.08, 0.22 - lift * 0.002);
    ctx.fillStyle = "#6b6457";
    ctx.beginPath();
    ctx.ellipse(hipW.x, groundY + 2, 34 * this.scale * (1 - Math.min(0.5, lift / 200)), 5 * this.scale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(this.homeX, groundY);
    ctx.scale(this.facing * this.scale, this.scale);
    const sd = this.seed * 100;
    const local: Pen = { ctx, boil: pen.boil, rough: 1.1 };
    const back = "#55555c";
    // Build: the heavyweight is drawn in thick strokes, the ninja lean.
    const w = this.style === "heavy" ? 1.35 : this.style === "ninja" ? 0.88 : 1;
    // Rear limbs (behind the body)
    line(local, s.hip.x, s.hip.y, s.rk.x, s.rk.y, sd + 1, { width: 3 * w, color: back });
    line(local, s.rk.x, s.rk.y, s.rf.x, s.rf.y, sd + 2, { width: 3 * w, color: back });
    this.foot(local, s.rf, s.rot, back);
    line(local, s.sh.x, s.sh.y, s.re.x, s.re.y, sd + 4, { width: 3 * w, color: back });
    line(local, s.re.x, s.re.y, s.rh.x, s.rh.y, sd + 5, { width: 3 * w, color: back });
    this.hand(local, s.re, s.rh, shade(this.color, -0.28), back, sd + 6, false);
    // Torso
    line(local, s.hip.x, s.hip.y, s.neck.x, s.neck.y, sd + 7, { width: 3.6 * w });
    // Front leg
    line(local, s.hip.x, s.hip.y, s.fk.x, s.fk.y, sd + 9, { width: 3.4 * w });
    line(local, s.fk.x, s.fk.y, s.ff.x, s.ff.y, sd + 10, { width: 3.4 * w });
    this.foot(local, s.ff, s.rot, INK);
    if (this.sport === "kungfu") this.belt(local, s, sd + 8);
    else this.trunks(local, s, sd + 8, this.sport === "fencing" ? "#f4f1ea" : this.color);
    if (this.style === "heavy") this.belly(local, s, sd + 30);
    // Head
    circle(local, s.head.x, s.head.y, HR, sd + 12, { fill: PAPER, width: 3 });
    this.face(local, s, t, sd);
    // Front arm (in front of everything)
    line(local, s.sh.x, s.sh.y, s.fe.x, s.fe.y, sd + 14, { width: 3.4 * w });
    line(local, s.fe.x, s.fe.y, s.fh.x, s.fh.y, sd + 15, { width: 3.4 * w });
    this.hand(local, s.fe, s.fh, this.color, INK, sd + 16, true);
    ctx.restore();
  }

  /** Gear in each hand: boxing gloves, bare fists, or an épée in the lead hand. */
  private hand(p: Pen, elbow: Pt, hand: Pt, color: string, ink: string, seed: number, lead: boolean) {
    if (this.sport === "boxing") { this.glove(p, elbow, hand, color, ink, seed); return; }
    if (this.sport === "fencing" && lead) { this.sword(p, elbow, hand, seed); return; }
    circle(p, hand.x, hand.y, 4.2, seed, { fill: PAPER, width: 2.2, color: ink, passes: 1 });
  }

  /** Épée: grip, bell guard and a long thin blade along the forearm. */
  private sword(p: Pen, elbow: Pt, hand: Pt, seed: number) {
    const { ctx } = p;
    const len = Math.hypot(hand.x - elbow.x, hand.y - elbow.y) || 1;
    const dx = (hand.x - elbow.x) / len, dy = (hand.y - elbow.y) / len;
    const tip = { x: hand.x + dx * 50, y: hand.y + dy * 50 };
    ctx.lineCap = "round";
    ctx.strokeStyle = INK; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(hand.x + dx * 3, hand.y + dy * 3); ctx.lineTo(tip.x, tip.y); ctx.stroke();
    ctx.strokeStyle = "#cfd6dd"; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(hand.x + dx * 4, hand.y + dy * 4); ctx.lineTo(tip.x - dx, tip.y - dy); ctx.stroke();
    // Bell guard (seen edge-on) and pommel
    ctx.save();
    ctx.translate(hand.x + dx * 3, hand.y + dy * 3);
    ctx.rotate(Math.atan2(dy, dx));
    ctx.fillStyle = "#e5e7eb";
    ctx.beginPath(); ctx.ellipse(0, 0, 2.2, 6.5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = INK; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.restore();
    circle(p, hand.x, hand.y, 3.6, seed, { fill: PAPER, width: 2, passes: 1 });
    line(p, hand.x - dx * 6, hand.y - dy * 6, hand.x, hand.y, seed + 1, { width: 2.6, passes: 1, rough: 0.3 });
  }

  /** Kung fu: a black belt knotted at the waist with two tails. */
  private belt(p: Pen, s: Skeleton, seed: number) {
    const up = { x: s.neck.x - s.hip.x, y: s.neck.y - s.hip.y };
    const l = Math.hypot(up.x, up.y) || 1;
    const ux = up.x / l, uy = up.y / l, nx = -uy, ny = ux;
    const w = { x: s.hip.x + ux * 7, y: s.hip.y + uy * 7 };
    line(p, w.x + nx * 7, w.y + ny * 7, w.x - nx * 7, w.y - ny * 7, seed, { width: 4.2, passes: 1, rough: 0.3 });
    const k = { x: w.x + nx * 3, y: w.y + ny * 3 };
    const sway = Math.sin(this.pose.lean * 6) * 2;
    line(p, k.x, k.y, k.x + 3 + sway, k.y + 10, seed + 1, { width: 2.6, passes: 1, rough: 0.4 });
    line(p, k.x, k.y, k.x - 2 + sway, k.y + 11, seed + 2, { width: 2.6, passes: 1, rough: 0.4 });
  }

  /** Boxing glove: padded mitt along the forearm, thumb, white cuff. */
  private glove(p: Pen, elbow: Pt, hand: Pt, color: string, ink: string, seed: number) {
    const { ctx } = p;
    const a = Math.atan2(hand.y - elbow.y, hand.x - elbow.x);
    ctx.save();
    ctx.translate(hand.x, hand.y);
    ctx.rotate(a);
    // Cuff (wrist wrap)
    ctx.fillStyle = "#f4f1ea";
    ctx.fillRect(-7, -4, 4.5, 8);
    ctx.strokeStyle = ink; ctx.lineWidth = 1.4;
    ctx.strokeRect(-7, -4, 4.5, 8);
    // Mitt
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(1.5, 0, 7.2, 6.3, 0, 0, Math.PI * 2);
    ctx.fill();
    // Thumb
    ctx.beginPath();
    ctx.ellipse(-0.5, -5.2, 3.6, 2.4, -0.35, 0, Math.PI * 2);
    ctx.fill();
    // Highlight + seam
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.beginPath(); ctx.ellipse(3, -2.4, 3, 1.6, -0.3, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    // Inked outlines (in local space so they boil with the rest)
    circle(p, hand.x + Math.cos(a) * 1.5, hand.y + Math.sin(a) * 1.5, 6.6, seed, { width: 2.2, color: ink, passes: 1 });
    line(p, hand.x + Math.cos(a) * 4 - Math.sin(a) * 1, hand.y + Math.sin(a) * 4 + Math.cos(a) * 1,
      hand.x + Math.cos(a) * 7, hand.y + Math.sin(a) * 7, seed + 1, { width: 1.2, color: ink, passes: 1, rough: 0.3 });
  }

  /** Boxer shorts: waistband + legs over the top of both thighs. */
  private trunks(p: Pen, s: Skeleton, seed: number, fill: string) {
    const { ctx } = p;
    const up = { x: s.neck.x - s.hip.x, y: s.neck.y - s.hip.y };
    const len = Math.hypot(up.x, up.y) || 1;
    const ux = up.x / len, uy = up.y / len;
    const nx = -uy, ny = ux; // perpendicular
    const waist = { x: s.hip.x + ux * 9, y: s.hip.y + uy * 9 };
    const at = (k: Pt, f: number) => ({ x: s.hip.x + (k.x - s.hip.x) * f, y: s.hip.y + (k.y - s.hip.y) * f });
    const fk = at(s.fk, 0.42), rk = at(s.rk, 0.42);
    const pts = [
      { x: waist.x + nx * 7, y: waist.y + ny * 7 },
      { x: waist.x - nx * 7, y: waist.y - ny * 7 },
      { x: rk.x - 4, y: rk.y }, { x: rk.x + 4, y: rk.y },
      { x: s.hip.x, y: s.hip.y + 3 },
      { x: fk.x - 4, y: fk.y }, { x: fk.x + 4, y: fk.y },
    ];
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(pts[0]!.x, pts[0]!.y);
    for (const q of [pts[6]!, pts[5]!, pts[4]!, pts[3]!, pts[2]!, pts[1]!]) ctx.lineTo(q.x, q.y);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = INK; ctx.lineWidth = 2; ctx.lineJoin = "round";
    ctx.stroke();
    // Waistband: white on coloured trunks, the fighter's colour on white fencing breeches
    line(p, pts[0]!.x - ux * 1.5, pts[0]!.y - uy * 1.5, pts[1]!.x - ux * 1.5, pts[1]!.y - uy * 1.5, seed, { width: 2.6, color: fill === this.color ? "#f4f1ea" : this.color, passes: 1, rough: 0.3 });
  }

  /** Ninja: a dark hood over the head with a paper eye slit (head-local, +x = face). */
  private hood(p: Pen) {
    const { ctx } = p;
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, HR - 1.2, 0, Math.PI * 2);
    ctx.fillStyle = "#26262c";
    ctx.fill();
    ctx.clip();
    ctx.fillStyle = PAPER;
    ctx.beginPath();
    ctx.ellipse(6.5, 1.4, 6.5, 3.3, 0.06, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** Heavyweight: a spiky mohawk in the fighter's colour (head-local, -y = up). */
  private mohawk(p: Pen, seed: number) {
    const { ctx } = p;
    ctx.fillStyle = this.color;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.6;
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = -2.45 + i * 0.36; // from the back of the skull to the forehead
      const r0 = HR - 1, r1 = HR + 6 + (i === 1 || i === 2 ? 2 : 0);
      ctx.moveTo(Math.cos(a - 0.2) * r0, Math.sin(a - 0.2) * r0);
      ctx.lineTo(Math.cos(a - 0.08) * r1, Math.sin(a - 0.08) * r1);
      ctx.lineTo(Math.cos(a + 0.2) * r0, Math.sin(a + 0.2) * r0);
    }
    ctx.fill();
    ctx.stroke();
    // Stubble on the jaw
    for (let i = 0; i < 5; i++) {
      const a = 0.35 + i * 0.22;
      circle(p, Math.cos(a) * (HR - 3), Math.sin(a) * (HR - 3), 0.55, seed + i, { fill: INK, width: 0.6, passes: 1 });
    }
  }

  /** Heavyweight: a round gut hanging forward over the waistband. */
  private belly(p: Pen, s: Skeleton, seed: number) {
    const { ctx } = p;
    const ux = s.neck.x - s.hip.x, uy = s.neck.y - s.hip.y;
    const l = Math.hypot(ux, uy) || 1;
    const dx = ux / l, dy = uy / l; // up the torso
    const fx = -dy, fy = dx; // toward the opponent
    const cx = s.hip.x + dx * 16 + fx * 5, cy = s.hip.y + dy * 16 + fy * 5;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(Math.atan2(dy, dx));
    ctx.fillStyle = PAPER;
    ctx.beginPath();
    ctx.ellipse(0, 0, 12.5, 9.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.restore();
    // Navel
    circle(p, cx + fx * 4.5 - dx * 2, cy + fy * 4.5 - dy * 2, 1.1, seed + 1, { fill: INK, width: 0.8, passes: 1 });
  }

  /** Boot: a small inked shoe pointing forward. */
  private foot(p: Pen, at: Pt, rot: number, color: string) {
    const { ctx } = p;
    ctx.save();
    ctx.translate(at.x, at.y);
    ctx.rotate(rot);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-2.5, -4.5);
    ctx.lineTo(3, -4);
    ctx.quadraticCurveTo(9.5, -2.5, 9.5, 0.8);
    ctx.lineTo(-2.5, 0.8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private face(p: Pen, s: Skeleton, t: number, sd: number) {
    const { ctx } = p;
    const a = this.pose.lean + this.pose.head + s.rot;
    const hx = s.head.x, hy = s.head.y;
    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(a);
    const wave = Math.sin(t * 14 + this.seed) * 2.5;
    if (this.style === "heavy") {
      this.mohawk(p, sd + 20);
    } else {
      if (this.style === "ninja") this.hood(p);
      // Headband + flapping tails (behind the head = -x); the ninja's scarf trails longer.
      const tail = this.style === "ninja" ? 1.45 : 1;
      line(p, -10.5, -4, 10.5, -5, sd + 20, { width: 4, color: this.color, passes: 1, rough: 0.5 });
      line(p, -10, -4, -10 - 14 * tail, -1 + wave * tail, sd + 21, { width: 2.6, color: this.color, passes: 1, rough: 0.6 });
      line(p, -10, -3, -10 - 11 * tail, 6 - wave * tail, sd + 22, { width: 2.6, color: this.color, passes: 1, rough: 0.6 });
    }
    if (this.sport === "fencing") {
      // Fencing mask: dark mesh over the face, white bib under the chin.
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, -9.5);
      ctx.arc(0, 0, 10.6, -1.25, 1.25);
      ctx.closePath();
      ctx.fillStyle = "#34343a";
      ctx.fill();
      ctx.clip();
      ctx.strokeStyle = "rgba(255,255,255,0.3)";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      for (let i = -9; i <= 9; i += 3) { ctx.moveTo(0, i); ctx.lineTo(11, i); }
      for (let j = 2; j <= 11; j += 3) { ctx.moveTo(j, -10); ctx.lineTo(j, 10); }
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = "#f4f1ea";
      ctx.beginPath(); ctx.moveTo(2, 9); ctx.lineTo(10, 7); ctx.lineTo(8.5, 14); ctx.lineTo(1, 13); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = INK; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.restore();
      return;
    }
    const e = this.expression;
    if (e === "ko") {
      line(p, 2, -1, 7, 4, sd + 23, { width: 1.8, passes: 1 });
      line(p, 7, -1, 2, 4, sd + 24, { width: 1.8, passes: 1 });
      line(p, 2, 7, 8, 6, sd + 25, { width: 1.5, passes: 1 });
    } else if (e === "hurt") {
      line(p, 2, 0, 7, 2, sd + 23, { width: 2, passes: 1 });
      line(p, 2, 4, 7, 2, sd + 24, { width: 2, passes: 1 });
    } else if (e === "happy") {
      ctx.beginPath();
      ctx.lineWidth = 2;
      ctx.strokeStyle = INK;
      ctx.arc(5, 2, 2.6, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(5, 5, 3.5, Math.PI * 0.1, Math.PI * 0.9);
      ctx.stroke();
    } else {
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.arc(5.5, 1.5, 1.9, 0, Math.PI * 2);
      ctx.fill();
      // Determined brow, slanting down toward the opponent
      line(p, 1.5, -2.5, 9, -0.5, sd + 26, { width: this.style === "heavy" ? 2.9 : 2, passes: 1, rough: 0.4 });
      line(p, 4, 7, 9, 6.5, sd + 27, { width: 1.4, passes: 1, rough: 0.3 });
    }
    ctx.restore();
  }

  /** Roughly where a blow lands on this fighter (world coords). */
  target(groundY: number, high: boolean): Pt {
    const s = solve(this.pose);
    const q = high ? s.head : { x: (s.neck.x + s.hip.x) / 2, y: (s.neck.y + s.hip.y) / 2 };
    return this.world(groundY, q);
  }
}

/** Lighten (+) / darken (−) a hex colour. */
export function shade(hex: string, amt: number): string {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const t = amt < 0 ? 0 : 255;
  const k = Math.abs(amt);
  r = Math.round(r + (t - r) * k);
  g = Math.round(g + (t - g) * k);
  b = Math.round(b + (t - b) * k);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}
