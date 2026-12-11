import { burst, circle, hatch, HIGHLIGHT, INK, line, MARKER_RED, PAPER, PENCIL, rect, rng, text, type Pen } from "./sketch";
import { arrowHead, attackClip, CLIPS, Fighter, fletching, shade } from "./stickman";
import { SPORT_SHOUTS, type AttackKind, type FightStyle, type Side, type Sport } from "../game/rules";

/* ═══════════════════════════════════════════════════════════════════
   ArenaScene: a pencil-drawn but physically plausible fight night.
   • dark arena with a lighting truss, jumbotron and volumetric spots
   • tiered stands full of seated fans (perspective-scaled, depth-hazed)
   • a real ring: posts, 3 ropes with sag on all sides, corner pads,
     a printed mat, a skirted apron, ring steps and a barricade
   • backlit front-row silhouettes holding up phones and signs
   Rendering: the static-ish background and foreground are cached in
   offscreen layers redrawn at ~12 fps ("animated on twos", like hand
   drawn animation); fighters and impact FX are drawn live at 60 fps.
   Logical size 960×540.
   ═══════════════════════════════════════════════════════════════════ */

export interface Scene {
  readonly width: number;
  readonly height: number;
  update(dtMs: number): void;
  draw(ctx: CanvasRenderingContext2D): void;
}

type Mode = "cheer" | "clap" | "pump" | "sign" | "idle" | "phone" | "finger" | "wave";
type Hair = "short" | "long" | "cap" | "bald" | "curly" | "beanie" | "bun";
type Fan = {
  x: number; y: number; s: number; tier: number;
  kind: "seat" | "stand" | "front";
  phase: number; eager: number; mode: Mode; sign: string;
  team: Side | null; seed: number;
  shirt: string; skin: string; hair: Hair; hairColor: string; hatColor: string;
};

type Fx =
  | { k: "impact"; x: number; y: number; t0: number; dur: number; label: string; size: number; seed: number; rot: number; fill: string }
  | { k: "dmg"; x: number; y: number; t0: number; dur: number; label: string; color: string }
  | { k: "ink"; x: number; y: number; vx: number; vy: number; t0: number; dur: number; r: number; color: string }
  | { k: "speed"; t0: number; dur: number; dir: 1 | -1; y: number }
  | { k: "flash"; x: number; y: number; t0: number; dur: number; r: number }
  | { k: "confetti"; x: number; y: number; vx: number; vy: number; t0: number; dur: number; color: string; spin: number }
  /** Archery: an arrow in flight from (x0,y0) to (x1,y1), bowed upward by `arc` px. */
  | { k: "arrow"; x0: number; y0: number; x1: number; y1: number; arc: number; t0: number; dur: number; color: string }
  /** Archery misfire: the arrow slips off the string and tumbles to the floor. */
  | { k: "flop"; x: number; y: number; dir: 1 | -1; t0: number; dur: number; color: string };

const SIGNS = ["KO!", "TYPE!", "WPM!", "GO!", "100+", "ASDF", "QWERTY", "CTRL+Z", "♥", "NO TYPOS", "JKL;", "FASTER!", "SPACEBAR!", "HOME ROW"];
/** Bright poster boards so signs read against the dark, hazy stands. */
const SIGN_BOARDS = ["#fffdf2", "#ffe45c", "#ffd1dc", "#cdeefe", "#d9f99d"];
const SIGN_INKS = [MARKER_RED, INK, "#1d4ed8", "#7e22ce"];
type SignMark = { x: number; y: number; s: number; label: string; board: string; ink: string; rot: number };
const SHIRTS = ["#b9a68a", "#8fa5bb", "#b97f7f", "#97b08f", "#cdb76c", "#a593bd", "#7f8b96", "#cc9670", "#6f7c86", "#d8cdb8", "#5f6b5a", "#9c6b5a", "#e0e0d8", "#3f4a5a"];
const SKINS = ["#f2d5bd", "#e5bb98", "#cf9e78", "#a9744f", "#835438", "#f5dfcc"];
const HAIRS = ["#2b2622", "#4a3627", "#6b4a2f", "#a0784f", "#c9b27a", "#7a7a7a", "#1c1c1c"];
const HAIR_STYLES: Hair[] = ["short", "short", "long", "cap", "bald", "curly", "beanie", "bun", "short", "long"];
const HAZE = "#5d5950";

const W = 960, H = 540;
const GROUND = 404;
const LAYER_MS = 83;
/** Background layers are hazy pencil work; ~1.3 px per logical px is plenty and
 *  cuts fill cost >3x on HiDPI screens. Fighters/FX stay at full resolution. */
const LAYER_MAX_SCALE = 1.3;
/** Main-thread time per frame we allow for repainting the cached layers. */
const FRAME_BUDGET_MS = 3;

// Ring geometry (perspective box)
const MAT_BACK_Y = 384, MAT_FRONT_Y = 418;
const BL = 198, BR = 762; // back posts x
const FL = 150, FR = 810; // front posts x
const BACK_ROPES = [24, 48, 72];
const FRONT_ROPES = [28, 57, 86];
const ROPE_COLORS = [MARKER_RED, "#f4f1ea", "#1d4ed8"];
const STAND_ROWS = [128, 152, 178, 206, 236, 268, 302];
// Tag team: the waiting partner stands on the floor beside their corner.
const BENCH_X = 64;
const BENCH_GROUND = 478;
const BENCH_SCALE = 1.22;

export type ImpactInfo = { by: Side; kind: AttackKind; dmg: number; heavy: boolean; ko: boolean };
export type ReleaseInfo = { by: Side; kind: AttackKind; heavy: boolean };

/** Distance from centre to each fighter's mark, per sport (blade / bow reach). */
const SPORT_GAP: Record<Sport, number> = { boxing: 66, kungfu: 66, fencing: 112, archery: 200 };
/** Arrow lift by move (px at mid-flight): lobs drop in, snap shots fly flat. */
const ARROW_ARC: Partial<Record<AttackKind, number>> = { jab: 6, cross: 3, hook: 78, kick: 5, uppercut: 0, special: 14 };

/** A pre-rendered label (name plate) at device resolution. */
type Sprite = { c: HTMLCanvasElement; w: number; h: number };
const PLATE_FONT = "'Permanent Marker', 'Patrick Hand', cursive";

function fontsReady(): boolean {
  try { return document.fonts?.check?.(`16px ${PLATE_FONT}`) ?? true; } catch { return true; }
}

function mix(a: string, b: string, k: number): string {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (sh: number) => Math.round(((pa >> sh) & 255) * (1 - k) + ((pb >> sh) & 255) * k);
  return `#${((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1)}`;
}

/**
 * A double-buffered, time-sliced layer: the next frame is painted into
 * `work` a few milliseconds at a time (a generator yields between chunks)
 * and swapped into `show` once complete. The main thread never blocks on
 * the crowd, so typing and the fighters stay at 60 fps; slower machines
 * simply animate the crowd at a lower rate.
 */
type Layer = {
  show: HTMLCanvasElement;
  work: HTMLCanvasElement;
  wx: CanvasRenderingContext2D;
  ready: boolean;
  job: Iterator<void> | null;
  startedAt: number;
};
function makeLayer(): Layer | null {
  if (typeof document === "undefined") return null;
  const a = document.createElement("canvas");
  const b = document.createElement("canvas");
  const wx = b.getContext("2d");
  return a.getContext("2d") && wx ? { show: a, work: b, wx, ready: false, job: null, startedAt: -1e9 } : null;
}

export class ArenaScene implements Scene {
  readonly width = W;
  readonly height = H;
  left: Fighter;
  right: Fighter;
  venue = "BACKYARD BRAWL";
  venueAccent = "#8a6d3b";
  /** Venue + gear + moves. Fencing needs more distance (blade reach). */
  sport: Sport = "boxing";
  private lampAt = -1e9;
  private lampSide: Side = "L";
  excitement = 0.15;
  onImpact?: (info: ImpactInfo) => void;
  onStumble?: (by: Side) => void;
  /** Archery: an arrow just left the bow (fires before onImpact). */
  onRelease?: (info: ReleaseInfo) => void;

  private fans: Fan[] = [];
  private tiers: Fan[][] = [];
  private standers: Fan[] = [];
  private fronters: Fan[] = [];
  private flip = false;
  private fx: Fx[] = [];
  private timers: { at: number; fn: () => void }[] = [];
  private now = 0;
  private shake = 0;
  private flashChance = 0;
  private fxSeed = 1;
  private koBanner: { t0: number; label: string } | null = null;
  private back = makeLayer();
  private front = makeLayer();
  /** Name plates over the fighters ("" = none). */
  private names: Record<Side, string> = { L: "", R: "" };
  /** Tag team: the partner waiting outside the ring on each side. */
  private bench: Record<Side, { f: Fighter; name: string } | null> = { L: null, R: null };
  private sprites = new Map<string, Sprite>();
  private spriteK = 0;
  /** While painting the stands, signs are collected here and drawn after the haze. */
  private signSink: SignMark[] | null = null;

  constructor(opts: { leftColor?: string; rightColor?: string; crowd?: "full" | "light" } = {}) {
    this.left = new Fighter({ facing: 1, homeX: W / 2 - 66, scale: 1.78, color: opts.leftColor ?? "#e63946", seed: 3 });
    this.right = new Fighter({ facing: -1, homeX: W / 2 + 66, scale: 1.78, color: opts.rightColor ?? "#1d4ed8", seed: 11 });
    this.buildCrowd(opts.crowd ?? "full");
  }

  fighter(side: Side) { return side === "L" ? this.left : this.right; }
  other(side: Side): Side { return side === "L" ? "R" : "L"; }
  setStyles(l: FightStyle, r: FightStyle) { this.left.style = l; this.right.style = r; }

  /** Name plates above the two fighters; fans also wave "GO <NAME>!" signs. */
  setNames(l: string, r: string) {
    this.names = { L: l.trim(), R: r.trim() };
  }

  /** Tag team: put (or clear) a waiting partner at ringside on one side. */
  setBench(side: Side, p: { name: string; color: string; style: FightStyle } | null) {
    if (!p) this.bench[side] = null;
    else {
      const f = new Fighter({
        facing: side === "L" ? 1 : -1, homeX: side === "L" ? BENCH_X : W - BENCH_X,
        scale: BENCH_SCALE, color: p.color, seed: side === "L" ? 23 : 29,
      });
      f.style = p.style;
      f.sport = this.sport;
      this.bench[side] = { f, name: p.name.trim() };
    }
    this.repaint(); // ringside fans make room for the partner
  }

  private repaint() {
    if (this.back) { this.back.ready = false; this.back.job = null; }
    if (this.front) { this.front.ready = false; this.front.job = null; }
  }

  setSport(sport: Sport) {
    this.sport = sport;
    this.left.sport = this.right.sport = sport;
    for (const b of [this.bench.L, this.bench.R]) if (b) { b.f.sport = sport; b.f.reset(); }
    const gap = SPORT_GAP[sport];
    this.left.homeX = W / 2 - gap;
    this.right.homeX = W / 2 + gap;
    this.left.reset();
    this.right.reset();
    // Repaint the venue from scratch on the next frame.
    this.repaint();
  }

  reset() {
    this.left.reset();
    this.right.reset();
    this.bench.L?.f.reset();
    this.bench.R?.f.reset();
    this.fx = [];
    this.timers = [];
    this.koBanner = null;
    this.excitement = 0.2;
  }

  /* ── Crowd generation ─────────────────────────────────────── */

  private buildCrowd(density: "full" | "light") {
    const r = rng(1234);
    const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)]!;
    const modes: Mode[] = ["cheer", "clap", "pump", "idle", "cheer", "clap", "wave", "idle"];
    const thin = density === "light" ? 1.5 : 1;
    const fans: Fan[] = [];
    const person = (o: Partial<Fan> & Pick<Fan, "x" | "y" | "s" | "tier" | "kind">): Fan => {
      const depth = o.kind === "seat" ? 1 - o.tier / (STAND_ROWS.length - 1) : 0; // 1 = farthest
      const haze = o.kind === "seat" ? 0.15 + depth * 0.45 : o.kind === "front" ? 0 : 0.08;
      const team: Side | null = r() < 0.3 ? (o.x < W / 2 ? "L" : "R") : null;
      const special = r();
      // Signs cluster in the nearer (bigger, more readable) rows.
      const signP = o.kind === "seat" ? (o.tier >= 3 ? 0.09 : 0.045) : 0.07;
      const mode: Mode = special < signP ? "sign" : special < signP + 0.04 ? "phone" : special < signP + 0.06 ? "finger" : pick(modes);
      return {
        phase: r() * 10, eager: r(), mode, sign: pick(SIGNS), team, seed: Math.floor(r() * 1e6),
        shirt: mix(pick(SHIRTS), HAZE, haze), skin: mix(pick(SKINS), HAZE, haze * 0.8),
        hair: pick(HAIR_STYLES), hairColor: mix(pick(HAIRS), HAZE, haze * 0.6), hatColor: mix(pick(SHIRTS), HAZE, haze),
        ...o,
      };
    };
    // Tiered seating, far → near. Aisles at x≈300 and x≈660.
    STAND_ROWS.forEach((y, tier) => {
      const s = 0.27 + tier * 0.062;
      const gap = 36 * s * thin;
      for (let x = 8 + r() * gap; x < W; x += gap * (0.9 + r() * 0.2)) {
        if (Math.abs(x - 300) < 16 * s + 6 || Math.abs(x - 660) < 16 * s + 6) continue;
        if (r() < 0.06) continue; // empty seat
        fans.push(person({ x, y: y + (r() - 0.5) * 2, s: s * (0.92 + r() * 0.16), tier, kind: "seat" }));
      }
    });
    // Ringside, standing behind the barricade.
    for (const side of [-1, 1] as const) {
      for (let i = 0; i < Math.round(4 / thin); i++) {
        const x = side < 0 ? 26 + i * 30 + r() * 8 : W - 26 - i * 30 - r() * 8;
        fans.push(person({ x, y: 500 + (r() - 0.5) * 6, s: 0.84 + r() * 0.12, tier: 0, kind: "stand", team: side < 0 ? "L" : "R" }));
      }
    }
    // Front row: backlit silhouettes nearest the camera.
    for (let x = 30 + r() * 20; x < W - 10; x += 104 * thin * (0.82 + r() * 0.36)) {
      if (x > 400 && x < 560 && r() < 0.6) continue; // keep the apron logo readable
      fans.push(person({ x, y: 566 + r() * 10, s: 1.25 + r() * 0.2, tier: 0, kind: "front" }));
    }
    this.fans = fans;
    this.tiers = STAND_ROWS.map((_, i) => fans.filter((f) => f.kind === "seat" && f.tier === i));
    this.standers = fans.filter((f) => f.kind === "stand");
    this.fronters = fans.filter((f) => f.kind === "front");
  }

  /* ── Choreography ─────────────────────────────────────────── */

  private after(ms: number, fn: () => void) {
    this.timers.push({ at: this.now + ms, fn });
  }

  attack(by: Side, kind: AttackKind, dmg: number, heavy: boolean, opts: { ko?: boolean } = {}) {
    const atk = this.fighter(by);
    const def = this.fighter(this.other(by));
    if (atk.down || def.down) return;
    const clip = attackClip(kind, this.sport);
    atk.play(clip);
    atk.setExpression("focus", 400);
    if (clip.releaseAt != null && clip.impactAt != null) {
      // Ranged: the arrow leaves the bow, then flies to land exactly at impactAt.
      const flight = clip.impactAt - clip.releaseAt;
      this.after(clip.releaseAt, () => {
        if (atk.down || def.down) return;
        const from = atk.bowGrip(GROUND);
        const to = def.target(GROUND, kind !== "kick");
        const arc = ARROW_ARC[kind] ?? 6;
        // The special is a fanned three-arrow volley.
        const volley = kind === "special" ? [0, 1, 2] : [0];
        for (const i of volley) {
          this.fx.push({
            k: "arrow", x0: from.x, y0: from.y, x1: to.x, y1: to.y + (i - 1) * 9 * (volley.length > 1 ? 1 : 0),
            arc: arc + i * 16, t0: this.now + i * 16, dur: flight, color: atk.color,
          });
        }
        this.onRelease?.({ by, kind, heavy });
      });
    }
    this.after(clip.impactAt ?? 150, () => {
      if (def.down) return;
      const at = def.target(GROUND, kind !== "kick");
      const big = kind === "special" || !!opts.ko;
      this.benchReact(by, big ? 2 : heavy ? 1 : 0, !!opts.ko);
      if (opts.ko) {
        def.knockOut();
        this.after(700, () => atk.celebrate());
      } else {
        def.play(heavy ? CLIPS.hitHeavy! : CLIPS.hit!);
        def.setExpression("hurt", heavy ? 600 : 380);
      }
      const koShout = this.sport === "fencing" ? "TOUCHÉ! K.O.!" : this.sport === "archery" ? "BULLSEYE! K.O.!" : "K.O.!";
      const shouts = opts.ko ? [koShout] : SPORT_SHOUTS[this.sport][kind];
      if (this.sport === "fencing") { this.lampAt = this.now; this.lampSide = by; }
      this.fx.push({
        k: "impact", x: at.x + (by === "L" ? 8 : -8), y: at.y - 6, t0: this.now, dur: big ? 800 : heavy ? 520 : 420,
        label: shouts[Math.floor(Math.random() * shouts.length)]!, size: big ? 70 : heavy ? 50 : 36,
        seed: this.fxSeed++, rot: (Math.random() - 0.5) * 0.5, fill: big ? "#ff8fa3" : heavy ? "#ffb703" : HIGHLIGHT,
      });
      this.fx.push({ k: "dmg", x: at.x, y: at.y - 40, t0: this.now, dur: 900, label: `-${Math.round(dmg)}`, color: MARKER_RED });
      const n = big ? 16 : heavy ? 9 : 5;
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 0.08 + Math.random() * (big ? 0.35 : 0.2);
        this.fx.push({
          k: "ink", x: at.x, y: at.y, vx: Math.cos(a) * sp + (by === "L" ? 0.12 : -0.12), vy: Math.sin(a) * sp - 0.1,
          t0: this.now, dur: 500 + Math.random() * 300, r: 1.5 + Math.random() * 3, color: Math.random() < 0.3 ? def.color : INK,
        });
      }
      if (kind === "special") this.fx.push({ k: "speed", t0: this.now - 200, dur: 450, dir: by === "L" ? 1 : -1, y: at.y });
      this.shake = Math.max(this.shake, big ? 14 : heavy ? 6 : 2.5);
      this.excitement = Math.min(1, this.excitement + (big ? 0.6 : heavy ? 0.3 : 0.1));
      this.flashChance += big ? 10 : heavy ? 3 : 1;
      if (opts.ko) this.knockoutParty(by);
      this.onImpact?.({ by, kind, dmg, heavy, ko: !!opts.ko });
    });
  }

  stumble(by: Side, dmg: number, opts: { ko?: boolean } = {}) {
    const f = this.fighter(by);
    if (f.down) return;
    if (opts.ko) {
      f.knockOut();
      this.after(700, () => this.fighter(this.other(by)).celebrate());
      this.benchReact(this.other(by), 2, true);
      this.knockoutParty(this.other(by));
    } else {
      f.play(CLIPS.stumble!);
      f.setExpression("hurt", 500);
    }
    const head = f.target(GROUND, true);
    if (this.sport === "archery") {
      // String slip: the nocked arrow flops out of the bow onto the floor.
      const grip = f.bowGrip(GROUND);
      f.arrowOff = 700;
      this.fx.push({ k: "flop", x: grip.x, y: grip.y, dir: f.facing, t0: this.now, dur: 1100, color: f.color });
    }
    this.fx.push({
      k: "impact", x: head.x, y: head.y - 55, t0: this.now, dur: 650,
      label: opts.ko ? "OOF!" : this.sport === "archery" ? "MISFIRE!" : "TYPO!",
      size: 30, seed: this.fxSeed++, rot: (Math.random() - 0.5) * 0.4, fill: "#ffd6dc",
    });
    if (dmg > 0) this.fx.push({ k: "dmg", x: head.x, y: head.y - 20, t0: this.now, dur: 900, label: `-${Math.round(dmg)}`, color: MARKER_RED });
    this.excitement = Math.min(1, this.excitement + 0.08);
    this.onStumble?.(by);
  }

  flinch(by: Side) {
    const f = this.fighter(by);
    if (f.busy || f.down) return;
    f.play(CLIPS.flinch!);
  }

  /**
   * Tag partners react to their teammate's blows: a fist pump on big hits,
   * a wince when their own partner takes one, a celebration on the K.O.
   */
  private benchReact(by: Side, size: 0 | 1 | 2, ko: boolean) {
    const mate = this.bench[by]?.f;
    const rival = this.bench[this.other(by)]?.f;
    if (ko) {
      if (mate) this.after(700, () => mate.celebrate());
      rival?.setExpression("hurt", Infinity);
      return;
    }
    if (size === 0) return;
    if (mate && !mate.busy) { mate.play(CLIPS.uppercut!); mate.setExpression("happy", 700); }
    rival?.setExpression("hurt", size === 2 ? 900 : 500);
  }

  decision(winner: Side | null) {
    if (winner) {
      this.fighter(winner).celebrate();
      this.fighter(this.other(winner)).setExpression("hurt", Infinity);
      this.benchReact(winner, 2, true);
      this.knockoutParty(winner, "WINNER!");
    } else {
      this.koBanner = { t0: this.now, label: "DRAW!" };
      this.excitement = 0.8;
    }
  }

  private knockoutParty(winner: Side, label = "K.O.!") {
    this.koBanner = { t0: this.now, label };
    this.excitement = 1;
    this.flashChance += 25;
    const colors = [this.fighter(winner).color, HIGHLIGHT, "#ff8fa3", "#8ecae6", "#b5e48c"];
    for (let i = 0; i < 90; i++) {
      this.fx.push({
        k: "confetti", x: Math.random() * W, y: -20 - Math.random() * 200, vx: (Math.random() - 0.5) * 0.06,
        vy: 0.08 + Math.random() * 0.12, t0: this.now + Math.random() * 600, dur: 3200, color: colors[i % colors.length]!,
        spin: Math.random() * 10,
      });
    }
  }

  /* ── Loop ────────────────────────────────────────────────── */

  update(dtMs: number) {
    const dt = Math.min(dtMs, 50);
    this.now += dt;
    const t = this.now / 1000;
    const due = this.timers.filter((x) => x.at <= this.now);
    if (due.length) {
      this.timers = this.timers.filter((x) => x.at > this.now);
      due.forEach((x) => x.fn());
    }
    this.left.update(dt, t);
    this.right.update(dt, t);
    this.bench.L?.f.update(dt, t);
    this.bench.R?.f.update(dt, t);
    this.excitement = Math.max(0.12, this.excitement - dt * 0.00018);
    this.shake *= Math.pow(0.86, dt / 16);
    this.flashChance = Math.max(0, this.flashChance - dt * 0.004);
    const rate = (0.5 + this.excitement * 4 + this.flashChance) * (dt / 1000);
    if (Math.random() < rate) {
      const fan = this.fans[Math.floor(Math.random() * this.fans.length)]!;
      if (fan.kind === "seat") this.fx.push({ k: "flash", x: fan.x + 4 * fan.s, y: fan.y - 36 * fan.s, t0: this.now, dur: 220, r: 6 + fan.s * 12 });
    }
    this.fx = this.fx.filter((f) => this.now - f.t0 < f.dur);
  }

  draw(ctx: CanvasRenderingContext2D) {
    const t = this.now / 1000;
    const k = ctx.getTransform().a || 1;
    const pen: Pen = { ctx, boil: Math.floor(this.now / LAYER_MS), rough: 1.4 };
    this.pump(Math.min(k, LAYER_MAX_SCALE));

    ctx.save();
    if (this.shake > 0.3) ctx.translate((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake);
    if (this.back) ctx.drawImage(this.back.show, 0, 0, W, H);
    else for (const _ of this.paintBackGen(pen, t)) { /* no offscreen: paint inline */ }
    this.bench.L?.f.draw(pen, BENCH_GROUND, t);
    this.bench.R?.f.draw(pen, BENCH_GROUND, t);
    const lFront = this.left.busy && !this.right.busy;
    for (const fi of lFront ? [this.right, this.left] : [this.left, this.right]) fi.draw(pen, GROUND, t);
    if (this.front) ctx.drawImage(this.front.show, 0, 0, W, H);
    else for (const _ of this.paintFrontGen(pen, t)) { /* no offscreen: paint inline */ }
    this.drawPlates(pen, k);
    this.drawFx(pen);
    ctx.restore();
  }

  /* ── Name plates ─────────────────────────────────────────── */

  private drawPlates(pen: Pen, k: number) {
    if (k !== this.spriteK) { this.sprites.clear(); this.spriteK = k; }
    const ready = fontsReady();
    for (const side of ["L", "R"] as const) {
      const f = this.fighter(side);
      if (this.names[side]) {
        const h = f.target(GROUND, true);
        this.plate(pen, this.names[side], f.color, h.x, h.y - 11 * f.scale - 15, 15, ready, k);
      }
      const b = this.bench[side];
      if (b?.name) {
        const h = b.f.target(BENCH_GROUND, true);
        this.plate(pen, b.name, b.f.color, h.x, h.y - 11 * b.f.scale - 13, 13, ready, k);
      }
    }
  }

  /** A paper name plate with an ink-coloured dot; cached as a sprite once fonts are in. */
  private plate(pen: Pen, label: string, color: string, x: number, y: number, size: number, ready: boolean, k: number) {
    const { ctx } = pen;
    const key = `${label}|${color}|${size}`;
    let sp = ready ? this.sprites.get(key) : undefined;
    if (!sp) {
      ctx.save();
      ctx.font = `${size}px ${PLATE_FONT}`;
      const tw = ctx.measureText(label).width;
      ctx.restore();
      const dot = size * 0.32;
      const w = Math.ceil(tw + dot * 2 + 18), h = Math.ceil(size + 11);
      const paint = (c: CanvasRenderingContext2D) => {
        c.fillStyle = "#fffdf7";
        c.strokeStyle = INK;
        c.lineWidth = 2;
        c.beginPath();
        c.roundRect(1.5, 1.5, w - 3, h - 3, 6);
        c.fill();
        c.stroke();
        c.fillStyle = color;
        c.beginPath(); c.arc(7 + dot, h / 2, dot, 0, Math.PI * 2); c.fill();
        c.lineWidth = 1.2; c.stroke();
        c.font = `${size}px ${PLATE_FONT}`;
        c.textAlign = "left";
        c.textBaseline = "middle";
        c.fillStyle = color;
        c.fillText(label, 11 + dot * 2, h / 2 + 1);
      };
      if (ready && typeof document !== "undefined") {
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.ceil(w * k));
        c.height = Math.max(1, Math.ceil(h * k));
        const cx = c.getContext("2d");
        if (cx) { cx.setTransform(k, 0, 0, k, 0, 0); paint(cx); sp = { c, w, h }; this.sprites.set(key, sp); }
      }
      if (!sp) {
        // Web font still loading: draw directly (not cached) this frame.
        const px = Math.max(w / 2 + 4, Math.min(W - w / 2 - 4, x));
        ctx.save(); ctx.translate(px - w / 2, y - h / 2); paint(ctx); ctx.restore();
        return;
      }
    }
    const px = Math.max(sp.w / 2 + 4, Math.min(W - sp.w / 2 - 4, x));
    ctx.drawImage(sp.c, px - sp.w / 2, y - sp.h / 2, sp.w, sp.h);
  }

  /** Advance the layer painters within this frame's time budget. */
  private pump(scale: number) {
    const deadline = performance.now() + FRAME_BUDGET_MS;
    const jobs: [Layer | null, (p: Pen, t: number) => Generator<void>][] = [
      [this.back, (p, t) => this.paintBackGen(p, t)],
      [this.front, (p, t) => this.paintFrontGen(p, t)],
    ];
    if ((this.flip = !this.flip)) jobs.reverse(); // share the budget fairly
    for (const [L, gen] of jobs) {
      if (!L) continue;
      const pw = Math.round(W * scale), ph = Math.round(H * scale);
      if (L.show.width !== pw || L.show.height !== ph) {
        L.show.width = L.work.width = pw;
        L.show.height = L.work.height = ph;
        L.ready = false;
        L.job = null;
      }
      if (!L.job && (!L.ready || this.now - L.startedAt >= LAYER_MS)) {
        L.startedAt = this.now;
        L.wx.setTransform(1, 0, 0, 1, 0, 0);
        L.wx.clearRect(0, 0, pw, ph);
        L.wx.setTransform(scale, 0, 0, scale, 0, 0);
        L.job = gen({ ctx: L.wx, boil: Math.floor(this.now / LAYER_MS), rough: 1.4 }, this.now / 1000);
      }
      if (!L.job) continue;
      const blocking = !L.ready; // the very first frame must be complete
      for (;;) {
        if (L.job.next().done) {
          const shown = L.show;
          L.show = L.work;
          L.work = shown;
          L.wx = shown.getContext("2d")!;
          L.ready = true;
          L.job = null;
          break;
        }
        if (!blocking && performance.now() > deadline) break;
      }
    }
  }

  /* ── Background layer ─────────────────────────────────────── */

  private *paintBackGen(pen: Pen, t: number): Generator<void> {
    const { ctx } = pen;
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);
    // The arena is dark above the lights: graphite wash + crosshatching.
    const g = ctx.createLinearGradient(0, 0, 0, 360);
    g.addColorStop(0, "rgba(38,36,32,0.62)");
    g.addColorStop(0.55, "rgba(38,36,32,0.34)");
    g.addColorStop(1, "rgba(38,36,32,0.08)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, 360);
    hatch(pen, 0, 0, W, 120, 7, 9001, { alpha: 0.22, color: INK });
    hatch(pen, 0, 0, W, 70, 9, 9002, { alpha: 0.18, color: INK, angle: -1 });
    // Upper concourse rail + exit signs
    line(pen, 0, 112, W, 112, 9010, { width: 1.6, color: "#2d2b27", alpha: 0.8 });
    for (const x of [70, 890]) {
      ctx.fillStyle = "#2f7d4f";
      ctx.fillRect(x - 15, 96, 30, 11);
      text(pen, "EXIT", x, 101.5, { size: 8, color: "#d9f99d", font: "'Courier Prime', monospace" });
    }

    yield;
    yield* this.paintStandsGen(pen, t);
    this.paintTruss(pen);
    yield;

    // Volumetric spotlights (screen blend brightens the dark stands).
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    const lamps = [190, 350, 610, 770];
    lamps.forEach((lx, i) => {
      const sway = Math.sin(t * 0.6 + i * 1.7) * 14;
      const tx = 480 + (lx - 480) * 0.25 + sway;
      const cg = ctx.createLinearGradient(lx, 30, tx, GROUND);
      cg.addColorStop(0, "rgba(255,246,205,0.42)");
      cg.addColorStop(1, "rgba(255,246,205,0.06)");
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.moveTo(lx - 7, 34); ctx.lineTo(lx + 7, 34);
      ctx.lineTo(tx + 165, GROUND + 6); ctx.lineTo(tx - 165, GROUND + 6);
      ctx.closePath();
      ctx.fill();
    });
    ctx.restore();
    yield;

    if (this.sport === "boxing") this.paintRingBack(pen);
    else if (this.sport === "kungfu") this.paintDojoBack(pen);
    else if (this.sport === "archery") this.paintRangeBack(pen, t);
    else this.paintPisteBack(pen);
    yield;
    for (const f of this.standers) if (!this.benched(f)) this.drawStanding(pen, f, t);
  }

  /** Ringside fans step aside where a tag partner is standing. */
  private benched(f: Fan) { return !!(f.team && this.bench[f.team]); }

  private *paintStandsGen(pen: Pen, t: number): Generator<void> {
    const { ctx } = pen;
    const signs: SignMark[] = [];
    this.signSink = signs;
    for (let tier = 0; tier < STAND_ROWS.length; tier++) {
      const y = STAND_ROWS[tier]!;
      const s = 0.27 + tier * 0.062;
      const depth = 1 - tier / (STAND_ROWS.length - 1);
      const row = this.tiers[tier] ?? [];
      for (let i = 0; i < row.length; i++) {
        this.drawSeated(pen, row[i]!, t);
        if (i % 14 === 13) yield;
      }
      // Riser / seat-backs of this row hide the fans' laps.
      const h = 7 + 12 * s;
      ctx.fillStyle = mix("#8b8578", "#3a3731", depth * 0.6);
      ctx.fillRect(0, y - 1, W, h);
      line(pen, 0, y - 1, W, y - 1, 9100 + tier, { width: 1 + s * 1.8, color: "#2a2824", passes: 1, rough: 0.8 });
      // Seat-back ticks
      ctx.strokeStyle = "rgba(30,28,25,0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = (tier * 7) % 18; x < W; x += 30 * s) { ctx.moveTo(x, y + 1); ctx.lineTo(x, y + h - 2); }
      ctx.stroke();
      // Aisle stairs
      for (const ax of [300, 660]) {
        const aw = 9 * s + 3;
        ctx.fillStyle = mix("#7a7468", "#34312c", depth * 0.6);
        ctx.fillRect(ax - aw, y - 30 * s - 4, aw * 2, h + 30 * s + 4);
        line(pen, ax - aw, y + h * 0.5, ax + aw, y + h * 0.5, 9200 + tier + ax, { width: 1, color: "#2a2824", passes: 1, rough: 0.5 });
        line(pen, ax - aw, y - 30 * s - 4, ax - aw, y + h, 9300 + tier + ax, { width: 1.2, color: "#2a2824", passes: 1, rough: 0.5 });
        line(pen, ax + aw, y - 30 * s - 4, ax + aw, y + h, 9400 + tier + ax, { width: 1.2, color: "#2a2824", passes: 1, rough: 0.5 });
      }
      yield;
    }
    // Atmospheric haze between the stands and the ring.
    const hz = ctx.createLinearGradient(0, 200, 0, 380);
    hz.addColorStop(0, "rgba(251,247,238,0)");
    hz.addColorStop(1, "rgba(251,247,238,0.42)");
    ctx.fillStyle = hz;
    ctx.fillRect(0, 200, W, 180);
    // Signs go up after the haze so they stay bright and readable.
    this.signSink = null;
    for (const m of signs) this.paintSign(pen, m);

    // Ringside: a wall of LED advertising boards, then the arena floor.
    const wy = 321;
    ctx.fillStyle = "#2b2925";
    ctx.fillRect(0, wy, W, 30);
    const ads = ["TYPE FAST", "NO BACKSPACE", "HOME ROW", "QWERTY", "WPM", "CLEAN WORDS", "ASDF JKL;"];
    const leds = ["#ffe45c", "#7dd3fc", "#fda4af", "#bbf7d0", "#fdba74"];
    const shift = Math.floor(t / 4); // boards rotate every few seconds
    for (let i = 0, x = 4; x < W; i++, x += 138) {
      ctx.fillStyle = "#15140f";
      ctx.fillRect(x, wy + 4, 132, 22);
      text(pen, ads[(i + shift) % ads.length]!, x + 66, wy + 15.5, { size: 12, color: leds[(i + shift) % leds.length]! });
    }
    line(pen, 0, wy, W, wy, 9450, { width: 1.6, color: "#141310", passes: 1 });
    // Arena floor, down to the barricade (the ring/stage front covers the middle).
    const floorBot = 482;
    ctx.fillStyle = "#bdb5a4";
    ctx.fillRect(0, wy + 30, W, floorBot - wy - 30);
    hatch(pen, 0, wy + 30, W, floorBot - wy - 30, 8, 9460, { alpha: 0.22 });
  }

  /** A fan's poster: bright board, thick ink edge, bold marker lettering. */
  private paintSign(pen: Pen, m: SignMark) {
    const { ctx } = pen;
    const fs = Math.max(9, 16 * m.s);
    ctx.save();
    ctx.font = `${fs}px ${PLATE_FONT}`;
    const sw = ctx.measureText(m.label).width + fs * 0.9, sh = fs * 1.45;
    ctx.translate(m.x, m.y - sh / 2);
    ctx.rotate(m.rot);
    ctx.fillStyle = "rgba(20,18,15,0.35)";
    ctx.fillRect(-sw / 2 + 2, -sh / 2 + 2, sw, sh);
    ctx.fillStyle = m.board;
    ctx.fillRect(-sw / 2, -sh / 2, sw, sh);
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(1.2, 2.2 * m.s);
    ctx.strokeRect(-sw / 2, -sh / 2, sw, sh);
    ctx.fillStyle = m.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(m.label, 0, fs * 0.06);
    ctx.restore();
  }

  /** Fans of a named fighter sometimes cheer them by name. */
  private signLabel(f: Fan) {
    const n = f.team ? this.names[f.team] : "";
    if (n && f.seed % 2 === 0) return `GO ${n.toUpperCase().slice(0, 10)}!`;
    return f.sign;
  }

  private paintTruss(pen: Pen) {
    const { ctx } = pen;
    // Lighting truss
    line(pen, 30, 12, W - 30, 12, 9500, { width: 2.2, color: "#1f1d1a" });
    line(pen, 30, 28, W - 30, 28, 9501, { width: 2.2, color: "#1f1d1a" });
    ctx.strokeStyle = "rgba(31,29,26,0.8)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let x = 30, up = true; x < W - 30; x += 16, up = !up) {
      ctx.moveTo(x, up ? 12 : 28);
      ctx.lineTo(x + 16, up ? 28 : 12);
    }
    ctx.stroke();
    // Lamp cans
    for (const lx of [190, 350, 610, 770]) {
      ctx.fillStyle = "#26241f";
      ctx.beginPath();
      ctx.moveTo(lx - 9, 28); ctx.lineTo(lx + 9, 28); ctx.lineTo(lx + 7, 40); ctx.lineTo(lx - 7, 40);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = "#fff6c9";
      ctx.beginPath(); ctx.ellipse(lx, 40, 7, 2.6, 0, 0, Math.PI * 2); ctx.fill();
    }
    // Jumbotron
    const jx = 330, jy = 44, jw = 300, jh = 58;
    line(pen, jx + 40, 28, jx + 40, jy, 9510, { width: 1.4, color: "#1f1d1a", passes: 1 });
    line(pen, jx + jw - 40, 28, jx + jw - 40, jy, 9511, { width: 1.4, color: "#1f1d1a", passes: 1 });
    ctx.fillStyle = "#24221e";
    ctx.fillRect(jx, jy, jw, jh);
    ctx.fillStyle = "#14130f";
    ctx.fillRect(jx + 6, jy + 6, jw - 12, jh - 12);
    rect(pen, jx, jy, jw, jh, 9520, { width: 2, color: "#0f0e0c" });
    // LED dot texture
    ctx.fillStyle = "rgba(255,255,255,0.04)";
    for (let y = jy + 8; y < jy + jh - 8; y += 3) ctx.fillRect(jx + 8, y, jw - 16, 1);
    const label = `★ ${this.venue} ★`;
    ctx.save();
    ctx.font = "22px 'Permanent Marker', cursive";
    const tw = ctx.measureText(label).width;
    const size = Math.min(22, 22 * (jw - 36) / Math.max(1, tw));
    ctx.restore();
    text(pen, label, W / 2, jy + 24, { size, color: "#ffe45c" });
    text(pen, "● LIVE · FIGHT NIGHT", W / 2, jy + 44, { size: 10, color: shade(this.venueAccent, 0.35), font: "'Courier Prime', monospace" });
  }

  /** Kung fu dojo: tatami on a raised wooden stage, pillars, banner and lanterns. */
  private paintDojoBack(pen: Pen) {
    const { ctx } = pen;
    // Pillars + crossbeam + banner
    for (const x of [BL - 8, BR + 8]) {
      ctx.fillStyle = "#7a4b2a";
      ctx.fillRect(x - 6, 250, 12, MAT_BACK_Y - 250);
      line(pen, x - 6, 250, x - 6, MAT_BACK_Y, 9700 + x, { width: 1.8 });
      line(pen, x + 6, 250, x + 6, MAT_BACK_Y, 9701 + x, { width: 1.8 });
    }
    ctx.fillStyle = "#5c3a22";
    ctx.fillRect(BL - 26, 242, BR - BL + 52, 12);
    rect(pen, BL - 26, 242, BR - BL + 52, 12, 9710, { width: 1.8 });
    ctx.fillStyle = "#b91c1c";
    ctx.fillRect(400, 254, 160, 46);
    rect(pen, 400, 254, 160, 46, 9711, { width: 2 });
    text(pen, "TYPE-FU", 480, 277, { size: 22, color: "#fde68a" });
    // Paper lanterns
    for (const x of [260, 330, 630, 700]) {
      line(pen, x, 254, x, 268, 9720 + x, { width: 1.2, passes: 1 });
      ctx.fillStyle = "#ef4444";
      ctx.beginPath(); ctx.ellipse(x, 282, 10, 14, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = INK; ctx.lineWidth = 1.6; ctx.stroke();
      ctx.strokeStyle = "rgba(0,0,0,0.35)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x - 10, 278); ctx.lineTo(x + 10, 278); ctx.moveTo(x - 9, 287); ctx.lineTo(x + 9, 287); ctx.stroke();
    }
    // Tatami surface with mat borders (perspective grid)
    ctx.fillStyle = "#e7dfb8";
    ctx.beginPath();
    ctx.moveTo(BL, MAT_BACK_Y); ctx.lineTo(BR, MAT_BACK_Y); ctx.lineTo(FR, MAT_FRONT_Y); ctx.lineTo(FL, MAT_FRONT_Y);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = "#3f5a3a"; ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i <= 8; i++) {
      const k = i / 8;
      ctx.moveTo(BL + (BR - BL) * k, MAT_BACK_Y);
      ctx.lineTo(FL + (FR - FL) * k, MAT_FRONT_Y);
    }
    ctx.moveTo((BL + FL) / 2, (MAT_BACK_Y + MAT_FRONT_Y) / 2);
    ctx.lineTo((BR + FR) / 2, (MAT_BACK_Y + MAT_FRONT_Y) / 2);
    ctx.stroke();
    // Red competition border
    ctx.strokeStyle = "#b91c1c"; ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(BL + 14, MAT_BACK_Y + 2); ctx.lineTo(BR - 14, MAT_BACK_Y + 2); ctx.lineTo(FR - 18, MAT_FRONT_Y - 3); ctx.lineTo(FL + 18, MAT_FRONT_Y - 3); ctx.closePath();
    ctx.stroke();
    line(pen, BL, MAT_BACK_Y, BR, MAT_BACK_Y, 9730, { width: 2 });
    line(pen, BL, MAT_BACK_Y, FL, MAT_FRONT_Y, 9731, { width: 2 });
    line(pen, BR, MAT_BACK_Y, FR, MAT_FRONT_Y, 9732, { width: 2 });
  }

  /** Fencing piste: a long metal strip with its markings and the scoring box. */
  private paintPisteBack(pen: Pen) {
    const { ctx } = pen;
    // Raised floor
    ctx.fillStyle = "#d9d5cb";
    ctx.beginPath();
    ctx.moveTo(BL - 40, MAT_BACK_Y); ctx.lineTo(BR + 40, MAT_BACK_Y); ctx.lineTo(FR + 40, MAT_FRONT_Y); ctx.lineTo(FL - 40, MAT_FRONT_Y);
    ctx.closePath(); ctx.fill();
    // The piste strip
    const pl = 110, pr = 850, py0 = 392, py1 = 414;
    const g = ctx.createLinearGradient(0, py0, 0, py1);
    g.addColorStop(0, "#c9cfd6"); g.addColorStop(1, "#a9b1ba");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.moveTo(pl + 14, py0); ctx.lineTo(pr - 14, py0); ctx.lineTo(pr, py1); ctx.lineTo(pl, py1); ctx.closePath(); ctx.fill();
    // Warning zones (last 2 m) in red, end zones hatched
    ctx.fillStyle = "rgba(220,38,38,0.25)";
    ctx.fillRect(pl + 8, py0, 70, py1 - py0);
    ctx.fillRect(pr - 78, py0, 70, py1 - py0);
    line(pen, pl + 14, py0, pr - 14, py0, 9740, { width: 1.8 });
    line(pen, pl, py1, pr, py1, 9741, { width: 2.2 });
    ctx.strokeStyle = "#f8fafc"; ctx.lineWidth = 2;
    ctx.beginPath();
    for (const x of [480, 480 - 70, 480 + 70, pl + 78, pr - 78]) { ctx.moveTo(x, py0 + 1); ctx.lineTo(x + (x - 480) * 0.03, py1 - 1); }
    ctx.stroke();
    // Scoring box on a stand behind the piste
    ctx.fillStyle = "#2a2925";
    ctx.fillRect(452, 352, 56, 26);
    rect(pen, 452, 352, 56, 26, 9750, { width: 1.8 });
    line(pen, 480, 378, 480, MAT_BACK_Y, 9751, { width: 2.4 });
    for (const [x, c] of [[466, "#7f1d1d"], [494, "#14532d"]] as const) {
      ctx.fillStyle = c;
      ctx.beginPath(); ctx.arc(x, 365, 7, 0, Math.PI * 2); ctx.fill();
    }
    // Reels behind each fencer
    for (const x of [140, 820]) {
      ctx.fillStyle = "#3f3f46";
      ctx.fillRect(x - 12, MAT_BACK_Y - 14, 24, 14);
      rect(pen, x - 12, MAT_BACK_Y - 14, 24, 14, 9760 + x, { width: 1.4 });
    }
  }

  /**
   * Archery range: a mown turf lane with yardage lines and a shooting mark
   * under each archer, straw bales with target faces at both ends, and wind
   * flags that flutter (the back layer repaints ~12×/s with `t`).
   */
  private paintRangeBack(pen: Pen, t: number) {
    const { ctx } = pen;
    const bl = BL - 70, br = BR + 70, fl = FL - 80, fr = FR + 80;
    const at = (k: number, y: number) => {
      const f = (y - MAT_BACK_Y) / (MAT_FRONT_Y - MAT_BACK_Y);
      return (bl + (br - bl) * k) * (1 - f) + (fl + (fr - fl) * k) * f;
    };
    // Turf with mowing stripes (perspective strips across the lane)
    const strips = 12;
    for (let i = 0; i < strips; i++) {
      const k0 = i / strips, k1 = (i + 1) / strips;
      ctx.fillStyle = i % 2 ? "#9fc46c" : "#93b960";
      ctx.beginPath();
      ctx.moveTo(at(k0, MAT_BACK_Y), MAT_BACK_Y); ctx.lineTo(at(k1, MAT_BACK_Y), MAT_BACK_Y);
      ctx.lineTo(at(k1, MAT_FRONT_Y), MAT_FRONT_Y); ctx.lineTo(at(k0, MAT_FRONT_Y), MAT_FRONT_Y);
      ctx.closePath(); ctx.fill();
    }
    // Soft pool of light down the lane
    const pool = ctx.createRadialGradient(480, 402, 10, 480, 402, 320);
    pool.addColorStop(0, "rgba(255,250,215,0.4)");
    pool.addColorStop(1, "rgba(255,250,215,0)");
    ctx.fillStyle = pool;
    ctx.fillRect(fl, MAT_BACK_Y, fr - fl, MAT_FRONT_Y - MAT_BACK_Y);
    hatch(pen, fl, MAT_BACK_Y, fr - fl, MAT_FRONT_Y - MAT_BACK_Y, 9, 9800, { alpha: 0.12, color: "#2f4a1c" });
    // Yardage lines across the lane, labelled on the far edge
    const marks: [number, string][] = [[0.16, "30"], [0.28, "20"], [0.4, "10"], [0.5, "MID"], [0.6, "10"], [0.72, "20"], [0.84, "30"]];
    ctx.strokeStyle = "rgba(255,255,255,0.8)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (const [k] of marks) { ctx.moveTo(at(k, MAT_BACK_Y), MAT_BACK_Y + 1); ctx.lineTo(at(k, MAT_FRONT_Y), MAT_FRONT_Y - 1); }
    ctx.stroke();
    for (const [k, label] of marks) text(pen, label, at(k, MAT_BACK_Y), MAT_BACK_Y - 6, { size: 9, color: "#f8fafc", font: "'Courier Prime', monospace" });
    // A shooting mark (white bar) under each archer
    for (const side of [-1, 1]) {
      const x = W / 2 + side * SPORT_GAP.archery;
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.fillRect(x - 22, GROUND - 3, 44, 5);
      rect(pen, x - 22, GROUND - 3, 44, 5, 9810 + side, { width: 1, rough: 0.4 });
    }
    line(pen, bl, MAT_BACK_Y, br, MAT_BACK_Y, 9815, { width: 2 });
    // Straw bales with target faces at both ends
    for (const [x, seed] of [[118, 9820], [842, 9830]] as const) {
      const bw = 74, bh = 46, by = MAT_BACK_Y + 4 - bh;
      ctx.fillStyle = "#e3c46b";
      ctx.fillRect(x - bw / 2, by, bw, bh);
      hatch(pen, x - bw / 2, by, bw, bh, 4, seed, { alpha: 0.35, color: "#8a6a1f" });
      rect(pen, x - bw / 2, by, bw, bh, seed + 1, { width: 2 });
      line(pen, x - bw / 2, by + bh / 2, x + bw / 2, by + bh / 2, seed + 2, { width: 1.2, color: "#8a6a1f", passes: 1 });
      const ringColors = ["#f8fafc", "#1f2937", "#2563eb", "#dc2626", "#ffd23f"];
      ringColors.forEach((c, i) => {
        ctx.fillStyle = c;
        ctx.beginPath(); ctx.arc(x, by + bh / 2 - 2, 19 - i * 3.6, 0, Math.PI * 2); ctx.fill();
      });
      circle(pen, x, by + bh / 2 - 2, 19, seed + 3, { width: 1.8, passes: 1 });
      // A few arrows already in the bale
      for (const [ox, oy, a] of [[-7, -6, -0.4], [9, 4, 0.3], [2, 9, 0.05]] as const) {
        const sx = x + ox, sy = by + bh / 2 - 2 + oy;
        const dx = Math.cos(a), dy = Math.sin(a);
        line(pen, sx, sy, sx - dx * 18, sy - dy * 18 - 4, seed + 5 + ox, { width: 1.5, passes: 1, rough: 0.2 });
        fletching(ctx, sx - dx * 18, sy - dy * 18 - 4, dx, dy, ox < 0 ? this.left.color : this.right.color, 0.8);
      }
    }
    // Wind flags on poles behind the lane
    for (const [x, color, seed] of [[352, "#ffd23f", 9840], [608, "#ef4444", 9850]] as const) {
      line(pen, x, MAT_BACK_Y, x, 292, seed, { width: 2.2, color: "#4b4741" });
      const flap = (k: number) => Math.sin(t * 6 + k * 3 + x) * 5 * k;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x, 294);
      ctx.quadraticCurveTo(x + 18, 296 + flap(0.5), x + 38, 302 + flap(1));
      ctx.quadraticCurveTo(x + 18, 308 + flap(0.5), x, 314);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = INK; ctx.lineWidth = 1.6; ctx.stroke();
    }
  }

  /** Front face of the dojo stage, fencing floor or archery berm (no ropes). */
  private paintStageFront(pen: Pen) {
    const { ctx } = pen;
    const top = MAT_FRONT_Y, bot = 482;
    if (this.sport === "archery") {
      const fl = FL - 80, fr = FR + 80;
      ctx.fillStyle = "#7da552";
      ctx.fillRect(fl, top, fr - fl, 16);
      ctx.fillStyle = "#6a8f43";
      ctx.fillRect(fl, top + 16, fr - fl, 6);
      // Grass tufts along the edge
      ctx.strokeStyle = "#3f5f22"; ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let x = fl + 6, i = 0; x < fr; x += 11, i++) {
        const h = 4 + (i * 7) % 5;
        ctx.moveTo(x, top + 2); ctx.lineTo(x - 2, top - h);
        ctx.moveTo(x + 3, top + 2); ctx.lineTo(x + 4, top - h + 1);
      }
      ctx.stroke();
      line(pen, fl, top, fr, top, 9860, { width: 2.4 });
      line(pen, fl, top + 22, fr, top + 22, 9861, { width: 2 });
      ctx.fillStyle = PAPER;
      ctx.fillRect(345, 440, 270, 34);
      rect(pen, 345, 440, 270, 34, 9862, { width: 2 });
      text(pen, "KEYKO RANGE", 480, 458, { size: 21, color: "#14532d" });
      return;
    }
    if (this.sport === "kungfu") {
      ctx.fillStyle = "#a9794b";
      ctx.fillRect(FL, top, FR - FL, bot - top);
      ctx.strokeStyle = "rgba(60,35,15,0.45)"; ctx.lineWidth = 1;
      ctx.beginPath();
      for (let y = top + 12; y < bot; y += 13) { ctx.moveTo(FL, y); ctx.lineTo(FR, y); }
      for (let x = FL + 40, i = 0; x < FR; x += 80, i++) { const y = top + 12 + (i % 4) * 13; ctx.moveTo(x, y - 13); ctx.lineTo(x, y); }
      ctx.stroke();
      line(pen, FL, top, FR, top, 9770, { width: 2.8 });
      line(pen, FL, bot, FR, bot, 9771, { width: 2.2 });
      line(pen, FL, top, FL, bot, 9772, { width: 2.2 });
      line(pen, FR, top, FR, bot, 9773, { width: 2.2 });
      ctx.fillStyle = PAPER;
      ctx.fillRect(345, 428, 270, 36);
      rect(pen, 345, 428, 270, 36, 9774, { width: 2 });
      text(pen, "KEYKO DOJO", 480, 447, { size: 22, color: "#7f1d1d" });
    } else {
      ctx.fillStyle = "#b8b3a8";
      ctx.fillRect(FL - 40, top, FR - FL + 80, 18);
      line(pen, FL - 40, top, FR + 40, top, 9780, { width: 2.4 });
      line(pen, FL - 40, top + 18, FR + 40, top + 18, 9781, { width: 2 });
      ctx.fillStyle = PAPER;
      ctx.fillRect(345, 440, 270, 34);
      rect(pen, 345, 440, 270, 34, 9782, { width: 2 });
      text(pen, "KEYKO SALLE", 480, 458, { size: 21, color: INK });
    }
  }

  private rope(pen: Pen, x1: number, y1: number, x2: number, y2: number, sag: number, color: string, seed: number, alpha = 1) {
    const { ctx } = pen;
    const r = rng(seed * 31 + pen.boil);
    const mx = (x1 + x2) / 2 + (r() - 0.5) * 1.5;
    const my = (y1 + y2) / 2 + sag + (r() - 0.5) * 1.2;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = "round";
    const path = () => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.quadraticCurveTo(mx, my, x2, y2); };
    path(); ctx.strokeStyle = INK; ctx.lineWidth = 5; ctx.stroke();
    path(); ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.stroke();
    ctx.translate(0, -1);
    path(); ctx.strokeStyle = "rgba(255,255,255,0.55)"; ctx.lineWidth = 0.9; ctx.stroke();
    ctx.restore();
  }

  private post(pen: Pen, x: number, yBase: number, yTop: number, seed: number, w = 4) {
    const { ctx } = pen;
    ctx.fillStyle = "#b9b4a8";
    ctx.fillRect(x - w, yTop, w * 2, yBase - yTop);
    ctx.fillStyle = "rgba(255,255,255,0.45)";
    ctx.fillRect(x - w + 1.2, yTop + 2, 1.4, yBase - yTop - 4);
    line(pen, x - w, yBase, x - w, yTop, seed, { width: 1.8 });
    line(pen, x + w, yBase, x + w, yTop, seed + 1, { width: 1.8 });
    ctx.fillStyle = "#d8d3c7";
    ctx.beginPath(); ctx.ellipse(x, yTop, w + 0.5, 2.2, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = INK; ctx.lineWidth = 1.5; ctx.stroke();
  }

  private pad(pen: Pen, x: number, y: number, w: number, h: number, color: string, seed: number) {
    const { ctx } = pen;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - h / 2, w, h, 3);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.fillRect(x - w / 2 + 2, y - h / 2 + 1.5, w - 4, 2);
    rect(pen, x - w / 2, y - h / 2, w, h, seed, { width: 1.5, rough: 0.6 });
  }

  private paintRingBack(pen: Pen) {
    const { ctx } = pen;
    // Mat (canvas) with perspective
    ctx.fillStyle = "#f2ebd9";
    ctx.beginPath();
    ctx.moveTo(BL, MAT_BACK_Y); ctx.lineTo(BR, MAT_BACK_Y); ctx.lineTo(FR, MAT_FRONT_Y); ctx.lineTo(FL, MAT_FRONT_Y);
    ctx.closePath(); ctx.fill();
    // Pool of light on the mat
    const pool = ctx.createRadialGradient(480, 400, 10, 480, 400, 300);
    pool.addColorStop(0, "rgba(255,250,225,0.95)");
    pool.addColorStop(1, "rgba(255,250,225,0)");
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(BL, MAT_BACK_Y); ctx.lineTo(BR, MAT_BACK_Y); ctx.lineTo(FR, MAT_FRONT_Y); ctx.lineTo(FL, MAT_FRONT_Y);
    ctx.closePath(); ctx.clip();
    ctx.fillStyle = pool;
    ctx.fillRect(BL - 60, MAT_BACK_Y, FR - FL + 60, MAT_FRONT_Y - MAT_BACK_Y);
    hatch(pen, FL, MAT_BACK_Y, FR - FL, 7, 6, 9600, { alpha: 0.35 });
    // Printed logo on the canvas, squashed by perspective
    ctx.save();
    ctx.translate(480, 401);
    ctx.scale(1, 0.24);
    ctx.globalAlpha = 0.28;
    ctx.strokeStyle = shade(this.venueAccent, -0.2);
    ctx.lineWidth = 6;
    ctx.beginPath(); ctx.arc(0, 0, 150, 0, Math.PI * 2); ctx.stroke();
    ctx.font = "64px 'Permanent Marker', cursive";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = shade(this.venueAccent, -0.2);
    ctx.fillText("KEYKO", 0, 0);
    ctx.restore();
    ctx.restore();
    line(pen, BL, MAT_BACK_Y, BR, MAT_BACK_Y, 9610, { width: 2 });
    line(pen, BL, MAT_BACK_Y, FL, MAT_FRONT_Y, 9611, { width: 2 });
    line(pen, BR, MAT_BACK_Y, FR, MAT_FRONT_Y, 9612, { width: 2 });

    // Back posts, back ropes, side ropes
    this.post(pen, BL, MAT_BACK_Y, MAT_BACK_Y - 94, 9620, 3.5);
    this.post(pen, BR, MAT_BACK_Y, MAT_BACK_Y - 94, 9622, 3.5);
    BACK_ROPES.forEach((h, i) => {
      const yb = MAT_BACK_Y - h;
      const yf = MAT_FRONT_Y - FRONT_ROPES[i]!;
      this.rope(pen, BL, yb, BR, yb, 4, ROPE_COLORS[i]!, 9630 + i);
      this.rope(pen, BL, yb, FL, yf, 1.5, ROPE_COLORS[i]!, 9640 + i);
      this.rope(pen, BR, yb, FR, yf, 1.5, ROPE_COLORS[i]!, 9650 + i);
    });
    BACK_ROPES.forEach((h, i) => {
      this.pad(pen, BL, MAT_BACK_Y - h, 9, 12, this.left.color, 9660 + i);
      this.pad(pen, BR, MAT_BACK_Y - h, 9, 12, this.right.color, 9670 + i);
    });
  }

  /* ── Foreground layer ─────────────────────────────────────── */

  private *paintFrontGen(pen: Pen, t: number): Generator<void> {
    const { ctx } = pen;
    if (this.sport !== "boxing") {
      this.paintStageFront(pen);
      yield;
    } else {
    // Front ropes, translucent so fighters stay readable
    FRONT_ROPES.forEach((h, i) => {
      const y = MAT_FRONT_Y - h;
      this.rope(pen, FL, y, FR, y, 7, ROPE_COLORS[i]!, 9700 + i, 0.62);
    });
    // Apron / skirt
    const top = MAT_FRONT_Y, bot = 482;
    ctx.fillStyle = "#f5eedf";
    ctx.fillRect(FL, top, FR - FL, bot - top);
    // Fabric folds
    for (let x = FL + 14, i = 0; x < FR - 6; x += 22, i++) {
      if (i % 2 === 0) {
        ctx.fillStyle = "rgba(90,84,72,0.10)";
        ctx.fillRect(x, top + 2, 11, bot - top - 2);
      }
      line(pen, x, top + 3, x + (i % 2 ? 1.5 : -1.5), bot - 1, 9800 + i, { width: 0.9, color: PENCIL, passes: 1, rough: 0.6, alpha: 0.7 });
    }
    // Lit from above: top of the skirt brighter, bottom in shadow
    const sg = ctx.createLinearGradient(0, top, 0, bot);
    sg.addColorStop(0, "rgba(255,255,255,0)");
    sg.addColorStop(1, "rgba(60,55,48,0.25)");
    ctx.fillStyle = sg;
    ctx.fillRect(FL, top, FR - FL, bot - top);
    line(pen, FL, top, FR, top, 9850, { width: 2.8 });
    line(pen, FL, bot, FR, bot, 9851, { width: 2.2 });
    // Skirt banner
    ctx.fillStyle = PAPER;
    ctx.fillRect(335, 428, 290, 36);
    rect(pen, 335, 428, 290, 36, 9860, { width: 2 });
    text(pen, "KEYKO ARENA", 480, 447, { size: 23, color: INK });
    yield;
    // Ring steps (front-left corner)
    for (let i = 0; i < 3; i++) {
      const sx = 98 + i * 14, sy = 446 + i * 12;
      ctx.fillStyle = mix("#c9c1ae", "#5d5950", i * 0.12);
      ctx.fillRect(sx, sy - 12, FL - sx, 12 + (482 - sy));
      line(pen, sx, sy - 12, FL, sy - 12, 9870 + i, { width: 1.6 });
      line(pen, sx, sy - 12, sx, 486, 9880 + i, { width: 1.6 });
    }
    // Front posts + pads
    this.post(pen, FL, bot, MAT_FRONT_Y - 98, 9890, 5);
    this.post(pen, FR, bot, MAT_FRONT_Y - 98, 9892, 5);
    FRONT_ROPES.forEach((h, i) => {
      this.pad(pen, FL, MAT_FRONT_Y - h, 12, 15, this.left.color, 9900 + i);
      this.pad(pen, FR, MAT_FRONT_Y - h, 12, 15, this.right.color, 9910 + i);
    });
    }
    const bot = 482;
    // Floor + steel barricade
    ctx.fillStyle = "#cfc7b5";
    ctx.fillRect(0, bot, W, H - bot);
    hatch(pen, 0, bot, W, H - bot, 9, 9920, { alpha: 0.25 });
    for (const f of this.standers) if (!this.benched(f)) this.drawStanding(pen, f, t, true);
    yield;
    const by = 494;
    line(pen, 0, by, W, by, 9930, { width: 3, color: "#45423c" });
    line(pen, 0, by + 26, W, by + 26, 9931, { width: 2.4, color: "#45423c" });
    ctx.strokeStyle = "rgba(69,66,60,0.75)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let x = 6; x < W; x += 13) { ctx.moveTo(x, by); ctx.lineTo(x, by + 26); }
    ctx.stroke();
    for (let x = 60; x < W; x += 140) line(pen, x, by - 2, x, by + 34, 9940 + x, { width: 3.2, color: "#3a3833" });

    yield;
    for (let i = 0; i < this.fronters.length; i++) {
      this.drawFront(pen, this.fronters[i]!, t);
      if (i % 3 === 2) yield;
    }
  }

  /* ── People ───────────────────────────────────────────────── */

  private active(f: Fan) { return this.excitement > f.eager * 0.75; }

  private armPose(f: Fan, t: number, active: boolean): [[number, number], [number, number]] {
    const ph = t * (5 + f.eager * 4) + f.phase;
    let mode = f.mode;
    if (!active && mode !== "sign" && mode !== "phone") mode = "idle";
    switch (mode) {
      case "cheer": { const w = Math.sin(ph) * 0.35; return [[2.6 + w, 2.9 + w], [2.6 - w, 2.9 - w]]; }
      case "pump": { const u = (Math.sin(ph * 1.3) + 1) / 2; return [[0.35, 0.5], [1.7 + u * 1.15, 2.6 + u * 0.45]]; }
      case "clap": { const c = (Math.sin(ph * 1.8) + 1) / 2; return [[0.75 + c * 0.25, 1.95 - c * 0.45], [0.75 + c * 0.25, 1.95 - c * 0.45]]; }
      case "wave": { const w = Math.sin(ph * 1.2) * 0.5; return [[0.3, 0.4], [2.3 + w, 2.9 + w]]; }
      case "sign": return [[2.75, 3.0], [2.75, 3.0]];
      case "phone": return [[0.4, 0.4], [2.0, 2.9]];
      case "finger": { const u = (Math.sin(ph) + 1) / 2; return [[0.35, 0.4], [2.5 + u * 0.3, 3.0]]; }
      default: { const s = Math.sin(ph * 0.3) * 0.08; return [[0.25 + s, 0.15], [0.25 - s, 0.15]]; }
    }
  }

  /** Outlined limb (ink edge + sleeve/skin fill), like an inked drawing. */
  private limb(ctx: CanvasRenderingContext2D, pts: number[], w: number, fill: string, outline: boolean) {
    const path = () => {
      ctx.beginPath();
      ctx.moveTo(pts[0]!, pts[1]!);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i]!, pts[i + 1]!);
    };
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (outline) { path(); ctx.strokeStyle = INK; ctx.lineWidth = w + 1.6; ctx.stroke(); }
    path(); ctx.strokeStyle = fill; ctx.lineWidth = w; ctx.stroke();
  }

  private arms(pen: Pen, f: Fan, x: number, sy: number, s: number, t: number, active: boolean, outline: boolean) {
    const { ctx } = pen;
    const U = 11 * s, F = 10 * s;
    const pose = this.armPose(f, t, active);
    const hands: { x: number; y: number }[] = [];
    ([-1, 1] as const).forEach((side, i) => {
      const [a1, a2] = pose[i]!;
      const sx = x + side * 9 * s;
      const ex = sx + side * Math.sin(a1) * U, ey = sy + Math.cos(a1) * U;
      const hx = ex + side * Math.sin(a2) * F, hy = ey + Math.cos(a2) * F;
      this.limb(ctx, [sx, sy, ex, ey, hx, hy], Math.max(1.2, 4.2 * s), f.shirt, outline);
      ctx.fillStyle = f.skin;
      ctx.beginPath(); ctx.arc(hx, hy, Math.max(0.8, 2.4 * s), 0, Math.PI * 2); ctx.fill();
      hands.push({ x: hx, y: hy });
    });
    const mode = active || f.mode === "sign" || f.mode === "phone" ? f.mode : "idle";
    const [hl, hr] = hands as [{ x: number; y: number }, { x: number; y: number }];
    if (mode === "sign") {
      // Signs are always held up (they used to vanish whenever the crowd calmed).
      const mark: SignMark = {
        x: (hl.x + hr.x) / 2, y: Math.min(hl.y, hr.y), s,
        label: this.signLabel(f),
        board: SIGN_BOARDS[f.seed % SIGN_BOARDS.length]!,
        ink: f.team ? this.fighter(f.team).color : SIGN_INKS[f.seed % SIGN_INKS.length]!,
        rot: ((f.seed % 7) - 3) * 0.03,
      };
      if (this.signSink) this.signSink.push(mark);
      else this.paintSign(pen, mark);
    } else if (mode === "phone") {
      ctx.fillStyle = "#1b1b1f";
      ctx.fillRect(hr.x - 3 * s, hr.y - 9 * s, 6 * s, 9.5 * s);
      ctx.fillStyle = "rgba(200,230,255,0.95)";
      ctx.fillRect(hr.x - 2.2 * s, hr.y - 8.2 * s, 4.4 * s, 7.6 * s);
    } else if (mode === "finger" && f.team) {
      ctx.fillStyle = this.fighter(f.team).color;
      ctx.beginPath(); ctx.ellipse(hr.x, hr.y - 3 * s, 4 * s, 5 * s, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillRect(hr.x - 1.4 * s, hr.y - 15 * s, 2.8 * s, 10 * s);
      ctx.strokeStyle = INK; ctx.lineWidth = Math.max(0.8, 1.2 * s);
      ctx.strokeRect(hr.x - 1.4 * s, hr.y - 15 * s, 2.8 * s, 10 * s);
    }
  }

  private head(pen: Pen, f: Fan, x: number, hy: number, r: number, faceDetail: boolean, cheering: boolean, ink: string) {
    const { ctx } = pen;
    // Hair behind the head
    if (f.hair === "long") {
      ctx.fillStyle = f.hairColor;
      ctx.fillRect(x - r * 1.05, hy - r * 0.2, r * 2.1, r * 1.7);
    }
    ctx.fillStyle = f.skin;
    ctx.beginPath(); ctx.arc(x, hy, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = ink; ctx.lineWidth = Math.max(0.7, r * 0.17);
    ctx.stroke();
    // Hair / hats on top
    ctx.fillStyle = f.hair === "cap" || f.hair === "beanie" ? f.hatColor : f.hairColor;
    switch (f.hair) {
      case "short": case "long":
        ctx.beginPath(); ctx.arc(x, hy - r * 0.05, r * 1.04, Math.PI * 1.08, Math.PI * 1.92); ctx.closePath(); ctx.fill(); break;
      case "curly":
        for (let i = -2; i <= 2; i++) { ctx.beginPath(); ctx.arc(x + i * r * 0.42, hy - r * 0.78 + Math.abs(i) * r * 0.16, r * 0.38, 0, Math.PI * 2); ctx.fill(); }
        break;
      case "cap":
        ctx.beginPath(); ctx.arc(x, hy - r * 0.15, r * 1.02, Math.PI, 0); ctx.closePath(); ctx.fill();
        ctx.fillRect(x - r * 1.15, hy - r * 0.2, r * 2.3, r * 0.22); break;
      case "beanie":
        ctx.beginPath(); ctx.arc(x, hy - r * 0.2, r * 1.03, Math.PI, 0); ctx.closePath(); ctx.fill();
        ctx.beginPath(); ctx.arc(x, hy - r * 1.25, r * 0.28, 0, Math.PI * 2); ctx.fill(); break;
      case "bun":
        ctx.beginPath(); ctx.arc(x, hy - r * 0.05, r * 1.04, Math.PI * 1.08, Math.PI * 1.92); ctx.closePath(); ctx.fill();
        ctx.beginPath(); ctx.arc(x, hy - r * 1.15, r * 0.42, 0, Math.PI * 2); ctx.fill(); break;
      default: break;
    }
    if (faceDetail) {
      ctx.fillStyle = ink;
      ctx.beginPath(); ctx.arc(x - r * 0.35, hy + r * 0.05, Math.max(0.6, r * 0.11), 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(x + r * 0.35, hy + r * 0.05, Math.max(0.6, r * 0.11), 0, Math.PI * 2); ctx.fill();
      if (cheering) {
        ctx.fillStyle = "#5b2a2a";
        ctx.beginPath(); ctx.ellipse(x, hy + r * 0.5, r * 0.26, r * 0.3, 0, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.lineWidth = Math.max(0.6, r * 0.1);
        ctx.beginPath(); ctx.arc(x, hy + r * 0.32, r * 0.28, 0.25, Math.PI - 0.25); ctx.stroke();
      }
    }
  }

  private drawSeated(pen: Pen, f: Fan, t: number) {
    const { ctx } = pen;
    const s = f.s;
    const active = this.active(f);
    const exc = this.excitement;
    const speed = 5 + f.eager * 4;
    const bob = Math.abs(Math.sin(t * speed * (active ? 1 : 0.3) + f.phase)) * (active ? 2 + 7 * exc : 0.8) * s;
    const rise = active && exc > 0.5 && f.eager < exc - 0.25 ? 11 * s : 0; // jump to their feet
    const y0 = f.y - bob - rise;
    const sy = y0 - 22 * s;
    const outline = s > 0.36;
    const ink = s > 0.36 ? "#2a2824" : "#3d3a34";
    // Torso
    ctx.fillStyle = f.shirt;
    ctx.beginPath();
    ctx.moveTo(f.x - 10 * s, sy); ctx.lineTo(f.x + 10 * s, sy);
    ctx.lineTo(f.x + 8 * s, y0 + 4); ctx.lineTo(f.x - 8 * s, y0 + 4);
    ctx.closePath(); ctx.fill();
    if (outline) { ctx.strokeStyle = ink; ctx.lineWidth = 1.1; ctx.stroke(); }
    if (f.team) {
      ctx.fillStyle = mix(this.fighter(f.team).color, HAZE, 0.4 * (1 - f.tier / 6));
      ctx.fillRect(f.x - 9 * s, sy + 1, 18 * s, 3.5 * s);
    }
    this.arms(pen, f, f.x, sy + 1.5 * s, s, t, active, outline);
    this.head(pen, f, f.x, sy - 9.5 * s, 7.6 * s, s > 0.42, active && exc > 0.35, ink);
  }

  private drawStanding(pen: Pen, f: Fan, t: number, legsOnly = false) {
    const { ctx } = pen;
    const s = f.s;
    const active = this.active(f);
    const exc = this.excitement;
    const bob = Math.abs(Math.sin(t * (5 + f.eager * 4) * (active ? 1 : 0.3) + f.phase)) * (active ? 2 + 6 * exc : 0.6) * s;
    const hip = f.y - 34 * s - bob;
    if (legsOnly) {
      // Legs are drawn in the foreground pass, behind the barricade bars.
      this.limb(ctx, [f.x - 3 * s, hip, f.x - 6 * s, f.y], 5 * s, "#4a4a52", true);
      this.limb(ctx, [f.x + 3 * s, hip, f.x + 6 * s, f.y], 5 * s, "#4a4a52", true);
      return;
    }
    const sy = hip - 26 * s;
    ctx.fillStyle = f.shirt;
    ctx.beginPath();
    ctx.moveTo(f.x - 11 * s, sy); ctx.lineTo(f.x + 11 * s, sy);
    ctx.lineTo(f.x + 8.5 * s, hip); ctx.lineTo(f.x - 8.5 * s, hip);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = INK; ctx.lineWidth = 1.4; ctx.stroke();
    if (f.team) {
      ctx.fillStyle = this.fighter(f.team).color;
      ctx.fillRect(f.x - 10 * s, sy + 1, 20 * s, 4 * s);
    }
    this.arms(pen, f, f.x, sy + 2 * s, s * 1.08, t, active, true);
    this.head(pen, f, f.x, sy - 10.5 * s, 8.5 * s, true, active && exc > 0.3, INK);
  }

  /** Front row: backs of heads, backlit by the ring lights. */
  private drawFront(pen: Pen, f: Fan, t: number) {
    const { ctx } = pen;
    const s = f.s;
    const active = this.active(f);
    const exc = this.excitement;
    const bob = Math.abs(Math.sin(t * (4 + f.eager * 3) * (active ? 1 : 0.3) + f.phase)) * (active ? 3 + 8 * exc : 1) * s;
    const base = f.y - bob;
    const sy = base - 40 * s;
    const body = mix(f.shirt, "#2d2b27", 0.7);
    // Arms up behind the head first (silhouettes)
    const pose = this.armPose(f, t, active);
    const hands: { x: number; y: number }[] = [];
    ([-1, 1] as const).forEach((side, i) => {
      const [a1, a2] = pose[i]!;
      if (a1 < 1.2 && f.mode !== "phone") return; // arms down: hidden by the body
      const sx = f.x + side * 18 * s;
      const ex = sx + side * Math.sin(a1) * 17 * s, ey = sy + 4 * s + Math.cos(a1) * 17 * s;
      const hx = ex + side * Math.sin(a2) * 15 * s, hy = ey + Math.cos(a2) * 15 * s;
      this.limb(ctx, [sx, sy + 4 * s, ex, ey, hx, hy], 7 * s, body, true);
      ctx.fillStyle = mix(f.skin, "#2d2b27", 0.55);
      ctx.beginPath(); ctx.arc(hx, hy, 3.6 * s, 0, Math.PI * 2); ctx.fill();
      hands.push({ x: hx, y: hy });
    });
    // Shoulders
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.moveTo(f.x - 34 * s, base + 20);
    ctx.quadraticCurveTo(f.x - 32 * s, sy, f.x - 12 * s, sy - 2 * s);
    ctx.lineTo(f.x + 12 * s, sy - 2 * s);
    ctx.quadraticCurveTo(f.x + 32 * s, sy, f.x + 34 * s, base + 20);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = INK; ctx.lineWidth = 2; ctx.stroke();
    hatch(pen, f.x - 30 * s, sy + 6 * s, 60 * s, 30 * s, 6, f.seed, { alpha: 0.25, color: INK });
    if (f.team) {
      ctx.fillStyle = mix(this.fighter(f.team).color, "#2d2b27", 0.35);
      ctx.fillRect(f.x - 14 * s, sy - 1, 28 * s, 5 * s);
    }
    // Back of the head (+ ears) with a warm rim light from the ring
    const hy = sy - 14 * s, r = 14 * s;
    ctx.fillStyle = mix(f.skin, "#2d2b27", 0.5);
    ctx.beginPath(); ctx.ellipse(f.x - r * 0.95, hy + 2 * s, 3 * s, 4.5 * s, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(f.x + r * 0.95, hy + 2 * s, 3 * s, 4.5 * s, 0, 0, Math.PI * 2); ctx.fill();
    const hairDark = mix(f.hair === "cap" || f.hair === "beanie" ? f.hatColor : f.hairColor, "#1f1d1a", 0.45);
    ctx.fillStyle = f.hair === "bald" ? mix(f.skin, "#2d2b27", 0.45) : hairDark;
    ctx.beginPath(); ctx.arc(f.x, hy, r, 0, Math.PI * 2); ctx.fill();
    if (f.hair === "cap") { ctx.fillRect(f.x - r * 0.5, hy + r * 0.55, r, 3 * s); }
    if (f.hair === "bun") { ctx.beginPath(); ctx.arc(f.x, hy - r * 0.95, r * 0.42, 0, Math.PI * 2); ctx.fill(); }
    ctx.strokeStyle = INK; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(f.x, hy, r, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = "rgba(255,236,170,0.75)"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(f.x, hy, r - 1.5, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
    if (f.hair !== "bald") {
      ctx.strokeStyle = "rgba(0,0,0,0.35)"; ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = -3; i <= 3; i++) { ctx.moveTo(f.x + i * r * 0.22, hy - r * 0.8); ctx.quadraticCurveTo(f.x + i * r * 0.3, hy, f.x + i * r * 0.2, hy + r * 0.7); }
      ctx.stroke();
    }
    // Phones and signs held up, seen from behind
    const hr = hands[hands.length - 1];
    if (f.mode === "phone" && hr) {
      ctx.fillStyle = "#121214";
      ctx.fillRect(hr.x - 6 * s, hr.y - 16 * s, 12 * s, 18 * s);
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      ctx.fillRect(hr.x - 4 * s, hr.y - 14 * s, 3 * s, 3 * s);
    } else if (f.mode === "sign" && hands.length === 2 && (active || exc > 0.2)) {
      const cx = (hands[0]!.x + hands[1]!.x) / 2, cy = Math.min(hands[0]!.y, hands[1]!.y);
      const sw = 90 * s * 0.8, sh = 34 * s * 0.8;
      ctx.fillStyle = "#c8b48c";
      ctx.fillRect(cx - sw / 2, cy - sh, sw, sh);
      ctx.strokeStyle = INK; ctx.lineWidth = 2; ctx.strokeRect(cx - sw / 2, cy - sh, sw, sh);
      hatch(pen, cx - sw / 2, cy - sh, sw, sh, 5, f.seed + 3, { alpha: 0.2, color: INK });
    }
  }

  /* ── Live FX ─────────────────────────────────────────────── */

  private drawFx(pen: Pen) {
    const { ctx } = pen;
    if (this.sport === "fencing") {
      const age = this.now - this.lampAt;
      if (age < 900) {
        const x = this.lampSide === "L" ? 466 : 494;
        const c = this.lampSide === "L" ? "255,64,64" : "64,220,110";
        const a = age < 700 ? 1 : 1 - (age - 700) / 200;
        const glow = ctx.createRadialGradient(x, 365, 2, x, 365, 30);
        glow.addColorStop(0, `rgba(${c},${0.95 * a})`);
        glow.addColorStop(1, `rgba(${c},0)`);
        ctx.fillStyle = glow;
        ctx.beginPath(); ctx.arc(x, 365, 30, 0, Math.PI * 2); ctx.fill();
      }
    }
    for (const f of this.fx) {
      const age = this.now - f.t0;
      if (age < 0) continue;
      const k = age / f.dur;
      switch (f.k) {
        case "flash": {
          ctx.save();
          ctx.globalAlpha = 1 - k;
          ctx.globalCompositeOperation = "screen";
          const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r * 2);
          g.addColorStop(0, "rgba(255,255,255,1)");
          g.addColorStop(0.35, "rgba(255,250,220,0.85)");
          g.addColorStop(1, "rgba(255,250,220,0)");
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(f.x, f.y, f.r * 2, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(f.x - f.r * 1.7, f.y); ctx.lineTo(f.x + f.r * 1.7, f.y);
          ctx.moveTo(f.x, f.y - f.r * 1.7); ctx.lineTo(f.x, f.y + f.r * 1.7);
          ctx.stroke();
          ctx.restore();
          break;
        }
        case "speed": {
          ctx.save();
          ctx.globalAlpha = 0.6 * (1 - k);
          for (let i = 0; i < 14; i++) {
            const yy = f.y - 120 + i * 18 + ((i * 37) % 11);
            const x0 = f.dir > 0 ? 80 + ((i * 53) % 120) : W - 80 - ((i * 53) % 120);
            const len = 160 + ((i * 71) % 140);
            line(pen, x0, yy, x0 + f.dir * len, yy, 700 + i, { width: 1.6, passes: 1, color: INK });
          }
          ctx.restore();
          break;
        }
        case "impact": {
          const pop = k < 0.18 ? 0.5 + (k / 0.18) * 0.7 : 1.2 - Math.min(0.2, (k - 0.18) * 0.6);
          ctx.save();
          ctx.globalAlpha = k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1;
          ctx.translate(f.x, f.y);
          ctx.rotate(f.rot);
          ctx.scale(pop, pop);
          burst(pen, 0, 0, f.size, 9, f.seed, { fill: f.fill, width: 2.4 });
          text(pen, f.label, 0, 2, { size: f.size * 0.48, color: INK, stroke: "#fff", strokeWidth: 4 });
          ctx.restore();
          break;
        }
        case "dmg": {
          ctx.save();
          ctx.globalAlpha = 1 - k;
          text(pen, f.label, f.x, f.y - k * 50, { size: 26, color: f.color, stroke: PAPER, strokeWidth: 5 });
          ctx.restore();
          break;
        }
        case "ink": {
          ctx.save();
          ctx.globalAlpha = 1 - k;
          ctx.fillStyle = f.color;
          ctx.beginPath();
          ctx.arc(f.x + f.vx * age, f.y + f.vy * age + 0.0006 * age * age, f.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          break;
        }
        case "arrow": {
          // Position along a gentle parabola; heading follows the curve.
          const x = f.x0 + (f.x1 - f.x0) * k;
          const y = f.y0 + (f.y1 - f.y0) * k - f.arc * 4 * k * (1 - k);
          let dx = f.x1 - f.x0, dy = f.y1 - f.y0 - f.arc * 4 * (1 - 2 * k);
          const l = Math.hypot(dx, dy) || 1;
          dx /= l; dy /= l;
          const len = 58; // ≈ the nocked arrow at fighter scale
          ctx.save();
          ctx.lineCap = "round";
          // Motion trail
          ctx.strokeStyle = "rgba(27,27,31,0.28)";
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          for (const off of [-3, 3]) {
            ctx.moveTo(x - dx * (len + 4) - dy * off, y - dy * (len + 4) + dx * off);
            ctx.lineTo(x - dx * (len + 26) - dy * off, y - dy * (len + 26) + dx * off);
          }
          ctx.stroke();
          ctx.strokeStyle = INK;
          ctx.lineWidth = 3;
          ctx.beginPath(); ctx.moveTo(x - dx * len, y - dy * len); ctx.lineTo(x, y); ctx.stroke();
          ctx.strokeStyle = "#c08a4a";
          ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.moveTo(x - dx * (len - 3), y - dy * (len - 3)); ctx.lineTo(x - dx * 4, y - dy * 4); ctx.stroke();
          arrowHead(ctx, x, y, dx, dy, 1.7);
          fletching(ctx, x - dx * len, y - dy * len, dx, dy, f.color, 1.6);
          ctx.restore();
          break;
        }
        case "flop": {
          // Slips forward off the bow, then drops and settles on the floor.
          const tt = Math.min(age, 420);
          const x = f.x + f.dir * 0.05 * tt;
          const y = Math.min(GROUND - 4, f.y + 0.0012 * tt * tt);
          // Nose tips down as it falls, then it lies flat-ish on the floor.
          const tilt = y >= GROUND - 4 ? 0.25 : Math.min(1.2, tt / 300);
          const dx = Math.cos(tilt) * f.dir, dy = Math.sin(tilt);
          const half = 15;
          ctx.save();
          ctx.globalAlpha = k > 0.75 ? (1 - k) / 0.25 : 1;
          ctx.lineCap = "round";
          ctx.strokeStyle = INK;
          ctx.lineWidth = 1.8;
          ctx.beginPath(); ctx.moveTo(x - dx * half, y - dy * half); ctx.lineTo(x + dx * half, y + dy * half); ctx.stroke();
          arrowHead(ctx, x + dx * half, y + dy * half, dx, dy, 1);
          fletching(ctx, x - dx * half, y - dy * half, dx, dy, f.color, 1);
          ctx.restore();
          break;
        }
        case "confetti": {
          ctx.save();
          ctx.globalAlpha = k > 0.8 ? (1 - k) / 0.2 : 1;
          ctx.translate(f.x + f.vx * age + Math.sin(age / 300 + f.spin) * 12, f.y + f.vy * age);
          ctx.rotate(age / 200 + f.spin);
          ctx.fillStyle = f.color;
          ctx.fillRect(-4, -2.5, 8, 5);
          ctx.strokeStyle = INK; ctx.lineWidth = 1;
          ctx.strokeRect(-4, -2.5, 8, 5);
          ctx.restore();
          break;
        }
      }
    }
    if (this.koBanner) {
      const age = this.now - this.koBanner.t0;
      if (age > 120) {
        const k = Math.min(1, (age - 120) / 260);
        const sc = 2.2 - 1.2 * (1 - Math.pow(1 - k, 3));
        ctx.save();
        ctx.translate(W / 2, 175);
        ctx.rotate(-0.06);
        ctx.scale(sc, sc);
        ctx.globalAlpha = Math.min(1, k * 1.5);
        burst(pen, 0, 0, 92, 14, 4242, { fill: HIGHLIGHT, width: 3 });
        text(pen, this.koBanner.label, 0, 4, { size: 46, color: MARKER_RED, stroke: INK, strokeWidth: 7 });
        ctx.restore();
      }
    }
  }
}

/* ── Single-fighter showcase (lobby / versus cards) ─────────────── */

export class ShowcaseScene implements Scene {
  readonly width: number;
  readonly height: number;
  fighter: Fighter;
  private now = 0;
  private nextMove = 1400;
  private moveIdx = 0;
  private ground: number;
  animate = true;

  constructor(opts: { color: string; facing?: 1 | -1; width?: number; height?: number; style?: FightStyle; sport?: Sport }) {
    this.width = opts.width ?? 420;
    this.height = opts.height ?? 480;
    this.ground = this.height - 70;
    const scale = (this.height - 110) / 128;
    const facing = opts.facing ?? -1;
    // Stand a little "behind" centre so lunges stay inside the frame.
    this.fighter = new Fighter({ facing, homeX: this.width / 2, scale, color: opts.color, seed: 5 });
    this.place(opts.sport ?? "boxing");
    this.fighter.style = opts.style ?? "brawler";
    this.fighter.sport = opts.sport ?? "boxing";
  }

  setColor(c: string) { this.fighter.color = c; }
  setStyle(s: FightStyle) { this.fighter.style = s; this.nextMove = this.now + 200; }
  setSport(s: Sport) { this.fighter.sport = s; this.place(s); this.fighter.reset(); this.nextMove = this.now + 200; }

  /** Stand "behind" centre so lunges (and a blade) stay inside the frame. */
  private place(s: Sport) {
    const f = this.fighter;
    f.homeX = this.width / 2 - f.facing * this.width * (s === "fencing" ? 0.24 : s === "archery" ? 0.13 : 0.1);
  }

  update(dtMs: number) {
    const dt = Math.min(dtMs, 50);
    this.now += dt;
    if (this.animate && this.now > this.nextMove) {
      const moves: Record<FightStyle, AttackKind[]> = {
        boxer: ["jab", "cross", "hook", "uppercut"],
        kicker: ["kick", "jab", "kick", "cross"],
        brawler: ["jab", "kick", "uppercut", "cross", "hook"],
        ninja: ["jab", "jab", "kick", "cross", "kick"],
        heavy: ["hook", "cross", "uppercut"],
      };
      const list = moves[this.fighter.style];
      this.fighter.play(attackClip(list[this.moveIdx++ % list.length]!, this.fighter.sport));
      this.nextMove = this.now + 1300 + Math.random() * 900;
    }
    this.fighter.update(dt, this.now / 1000);
  }

  private bg: HTMLCanvasElement | null = null;
  private bgK = 0;

  /** Spotlight + floor never change: paint them once per resolution. */
  private backdrop(k: number) {
    if (this.bg && this.bgK === k) return this.bg;
    const c = this.bg ?? document.createElement("canvas");
    c.width = Math.round(this.width * k);
    c.height = Math.round(this.height * k);
    const x = c.getContext("2d")!;
    x.setTransform(k, 0, 0, k, 0, 0);
    const g = x.createRadialGradient(this.width / 2, this.ground, 10, this.width / 2, this.ground, this.width * 0.55);
    g.addColorStop(0, "rgba(255,228,92,0.35)");
    g.addColorStop(1, "rgba(255,228,92,0)");
    x.fillStyle = g;
    x.fillRect(0, 0, this.width, this.height);
    const pen: Pen = { ctx: x, boil: 0, rough: 1.4 };
    line(pen, 30, this.ground + 3, this.width - 30, this.ground + 3, 77, { width: 2.4 });
    hatch(pen, 50, this.ground + 6, this.width - 100, 14, 9, 78, { alpha: 0.35 });
    this.bg = c;
    this.bgK = k;
    return c;
  }

  draw(ctx: CanvasRenderingContext2D) {
    const pen: Pen = { ctx, boil: Math.floor(this.now / LAYER_MS), rough: 1.4 };
    ctx.clearRect(0, 0, this.width, this.height);
    if (typeof document !== "undefined") ctx.drawImage(this.backdrop(ctx.getTransform().a || 1), 0, 0, this.width, this.height);
    this.fighter.draw(pen, this.ground, this.now / 1000);
  }
}

