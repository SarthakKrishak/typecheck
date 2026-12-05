/* ═══════════════════════════════════════════════════════════════════
   Sketch — tiny hand-drawn canvas primitives.
   Every stroke is drawn twice with seeded jitter. The jitter seed mixes
   in a slowly ticking "boil" counter so lines wobble ~8×/s like a
   flip-book, while staying stable within a boil frame (no strobing).
   ═══════════════════════════════════════════════════════════════════ */

export const INK = "#1b1b1f";
export const PAPER = "#fbf7ee";
export const PENCIL = "#8a8579";
export const HIGHLIGHT = "#ffe45c";
export const MARKER_RED = "#e63946";

export type Pen = {
  ctx: CanvasRenderingContext2D;
  /** Boil frame — changes a few times per second. */
  boil: number;
  /** Jitter amplitude in px. */
  rough: number;
};

/** mulberry32 — fast, deterministic PRNG. */
export function rng(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mix = (seed: number, boil: number, pass: number) =>
  (Math.imul(seed | 0, 2654435761) ^ Math.imul(boil + 1, 40503) ^ Math.imul(pass + 3, 97)) | 0;

export function line(
  p: Pen, x1: number, y1: number, x2: number, y2: number, seed: number,
  opts: { width?: number; color?: string; passes?: number; rough?: number; alpha?: number } = {},
) {
  const { ctx } = p;
  const rough = opts.rough ?? p.rough;
  const passes = opts.passes ?? 2;
  // Hot path (hundreds of calls per frame): set state directly, no save/restore.
  ctx.strokeStyle = opts.color ?? INK;
  ctx.lineWidth = opts.width ?? 2.4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const prevAlpha = ctx.globalAlpha;
  if (opts.alpha != null) ctx.globalAlpha = prevAlpha * opts.alpha;
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  const nx = -(y2 - y1) / len;
  const ny = (x2 - x1) / len;
  for (let i = 0; i < passes; i++) {
    const r = rng(mix(seed, p.boil, i));
    const j = () => (r() - 0.5) * 2 * rough;
    const bow = (r() - 0.5) * Math.min(len * 0.04, rough * 2.2);
    const mx = (x1 + x2) / 2 + nx * bow;
    const my = (y1 + y2) / 2 + ny * bow;
    ctx.beginPath();
    ctx.moveTo(x1 + j(), y1 + j());
    ctx.quadraticCurveTo(mx + j() * 0.5, my + j() * 0.5, x2 + j(), y2 + j());
    if (i > 0) ctx.lineWidth = (opts.width ?? 2.4) * 0.6;
    ctx.stroke();
  }
  ctx.globalAlpha = prevAlpha;
}

export function circle(
  p: Pen, cx: number, cy: number, r: number, seed: number,
  opts: { width?: number; color?: string; fill?: string; rough?: number; passes?: number } = {},
) {
  const { ctx } = p;
  const rough = opts.rough ?? p.rough;
  ctx.save();
  if (opts.fill) {
    ctx.fillStyle = opts.fill;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = opts.color ?? INK;
  ctx.lineWidth = opts.width ?? 2.4;
  ctx.lineCap = "round";
  const passes = opts.passes ?? 2;
  for (let i = 0; i < passes; i++) {
    const rr = rng(mix(seed, p.boil, i));
    const jx = (rr() - 0.5) * rough;
    const jy = (rr() - 0.5) * rough;
    const rx = r * (1 + (rr() - 0.5) * 0.1);
    const ry = r * (1 + (rr() - 0.5) * 0.1);
    const a0 = rr() * Math.PI * 2;
    ctx.beginPath();
    // Slight gap/overlap so it reads as a hand-closed loop.
    ctx.ellipse(cx + jx, cy + jy, Math.max(0.5, rx), Math.max(0.5, ry), rr() * Math.PI, a0, a0 + Math.PI * 1.93);
    if (i > 0) ctx.lineWidth = (opts.width ?? 2.4) * 0.55;
    ctx.stroke();
  }
  ctx.restore();
}

export function rect(
  p: Pen, x: number, y: number, w: number, h: number, seed: number,
  opts: { width?: number; color?: string; fill?: string; rough?: number } = {},
) {
  if (opts.fill) {
    p.ctx.save();
    p.ctx.fillStyle = opts.fill;
    p.ctx.fillRect(x, y, w, h);
    p.ctx.restore();
  }
  const o = { width: opts.width, color: opts.color, rough: opts.rough };
  line(p, x, y, x + w, y, seed + 1, o);
  line(p, x + w, y, x + w, y + h, seed + 2, o);
  line(p, x + w, y + h, x, y + h, seed + 3, o);
  line(p, x, y + h, x, y, seed + 4, o);
}

/** Diagonal pencil hatching clipped to a rect. */
export function hatch(
  p: Pen, x: number, y: number, w: number, h: number, gap: number, seed: number,
  opts: { color?: string; width?: number; alpha?: number; angle?: 1 | -1 } = {},
) {
  const { ctx } = p;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const dir = opts.angle ?? 1;
  let k = 0;
  for (let d = -h; d < w + h; d += gap) {
    const x1 = dir > 0 ? x + d : x + w - d;
    const x2 = dir > 0 ? x + d + h : x + w - d - h;
    line(p, x1, y + h, x2, y, seed + k++, {
      color: opts.color ?? PENCIL, width: opts.width ?? 1, passes: 1, rough: 1.2, alpha: opts.alpha ?? 0.5,
    });
  }
  ctx.restore();
}

/** Comic impact star (spiky polygon). */
export function burst(
  p: Pen, cx: number, cy: number, r: number, spikes: number, seed: number,
  opts: { fill?: string; color?: string; width?: number } = {},
) {
  const { ctx } = p;
  const r0 = rng(mix(seed, 0, 0));
  const pts: [number, number][] = [];
  for (let i = 0; i < spikes * 2; i++) {
    const a = (i / (spikes * 2)) * Math.PI * 2 + r0() * 0.15;
    const rad = i % 2 === 0 ? r * (0.85 + r0() * 0.35) : r * (0.45 + r0() * 0.12);
    pts.push([cx + Math.cos(a) * rad, cy + Math.sin(a) * rad]);
  }
  ctx.save();
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = opts.fill ?? HIGHLIGHT;
  ctx.fill();
  ctx.restore();
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    line(p, a[0], a[1], b[0], b[1], seed * 7 + i, { width: opts.width ?? 2.2, color: opts.color ?? INK, passes: 1 });
  }
}

export function text(
  p: Pen, s: string, x: number, y: number,
  opts: { size?: number; font?: string; color?: string; align?: CanvasTextAlign; rot?: number; stroke?: string; strokeWidth?: number } = {},
) {
  const { ctx } = p;
  ctx.save();
  ctx.translate(x, y);
  if (opts.rot) ctx.rotate(opts.rot);
  ctx.font = `${opts.size ?? 20}px ${opts.font ?? "'Permanent Marker', 'Patrick Hand', cursive"}`;
  ctx.textAlign = opts.align ?? "center";
  ctx.textBaseline = "middle";
  if (opts.stroke) {
    ctx.lineJoin = "round";
    ctx.strokeStyle = opts.stroke;
    ctx.lineWidth = opts.strokeWidth ?? 5;
    ctx.strokeText(s, 0, 0);
  }
  ctx.fillStyle = opts.color ?? INK;
  ctx.fillText(s, 0, 0);
  ctx.restore();
}
