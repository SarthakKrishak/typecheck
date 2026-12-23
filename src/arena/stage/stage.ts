import * as T from "three";
import type { AttackKind, Side } from "../game/rules";
import { INTRO, introShot, other, type ArenaScene, type Corner, type ImpactInfo, type PortraitScene, type Safe, type Scene, type SceneView } from "../render/scene";
import { asset, loadCast, type Cast } from "./cast";
import { quality, tooSlow } from "./quality";
import { clamp, ease } from "./body";
import { arrow, Fighter, kitColor } from "./fighter";
import { buildVenue, prefetchVenue, VENUES, type Venue, type VenueSpec } from "./venue";

/* The one WebGL renderer behind every screen, and the views it can show. */

const CALM = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const small = () => quality().level === 0 || matchMedia("(max-width: 760px), (pointer: coarse)").matches;

export type Float = (text: string, x: number, y: number, cls: string) => void;

class Stage {
  readonly renderer: T.WebGLRenderer;
  readonly canvas: HTMLCanvasElement;
  /** Shortest time between frames, ms. */
  interval = quality().frame;
  private scale = 1; private frames = 0; private spent = 0; private skip = 10;
  private before = 0; private tries = 0; private settled = false; private slow = 0; private good = 0; private raised = false;
  constructor() {
    const q = quality();
    this.canvas = document.createElement("canvas");
    // Without a graphics chip the browser would draw on the processor and typing would lag: show photos instead.
    this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: q.antialias, powerPreference: "high-performance", failIfMajorPerformanceCaveat: true, stencil: false });
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = q.shadow > 0;
    this.renderer.shadowMap.type = T.PCFShadowMap;
    this.renderer.setClearColor("#08090b");
    this.renderer.debug.checkShaderErrors = import.meta.env.DEV;
  }
  private was = "";
  size(w: number, h: number) {
    // A budget of pixels, not a density: a 4K screen costs no more than a laptop.
    const fit = Math.sqrt(quality().pixels / (w * h));
    const ratio = Math.min(1.75, devicePixelRatio || 1, fit) * this.scale, key = `${w} ${h} ${ratio}`;
    if (key === this.was) return; // setting the same size again would still clear and rebuild the picture
    this.was = key;
    this.renderer.setDrawingBufferSize(w, h, ratio);
  }
  /** After a pause or a cut, the first frames say nothing about speed. */
  rest() { this.skip = 10; this.frames = this.spent = 0; }
  /** Draw fewer pixels when the device keeps falling behind, and go back up once it was only a hiccup. */
  pace(dt: number, w: number, h: number) {
    if (this.settled) return;
    if (dt > 0.25 || !document.hasFocus()) { this.rest(); return; }
    if (this.skip > 0) { this.skip--; return; }
    this.spent += dt; this.frames++;
    if (this.frames < 16) return;
    const avg = (this.spent / this.frames) * 1000; this.frames = this.spent = 0;
    if (avg < Math.max(20.5, this.interval * 1.25)) {
      this.slow = 0; this.before = 0;
      if (this.scale < 1 && !this.raised && ++this.good > 25) { this.raised = true; this.scale = Math.min(1, this.scale / 0.78); this.tries--; this.skip = 4; this.size(w, h); }
      return;
    }
    this.good = 0;
    if (++this.slow < 2) return; // about half a second in a row
    this.slow = 0;
    if (this.before && avg > this.before * 0.93) {
      // Fewer pixels didn't help, so pixels aren't the problem: give them back and hold a steady 30.
      this.scale = Math.min(1, this.scale / 0.78); this.interval = 30; this.settled = true; this.size(w, h); return;
    }
    if (this.tries++ < 4) { this.before = avg; this.scale *= 0.78; this.skip = 4; this.size(w, h); if (this.tries === 3) tooSlow(); }
    else { this.interval = 30; this.settled = true; }
  }
}
let stage: Stage | null = null;
const getStage = () => (stage ??= new Stage());

/* Views outlive the screen that shows them for a moment: the ring walk and the
   fight share one scene, and a new view can reuse the old one's shaders. */
const kept = new Map<Scene, { view: View; timer: number }>();
/** The venue of a bout that just ended, if the next one is fought in the same place. */
function spareVenue(s: ArenaScene): Venue | null {
  for (const { view } of kept.values()) { const v = view instanceof BoutView ? view.lend(s) : null; if (v) return v; }
  return null;
}
const drop = (scene: Scene) => { const k = kept.get(scene); if (k) { clearTimeout(k.timer); kept.delete(scene); k.view.dispose(); } };

/** Attach the 3D view for `scene` to `host`. Resolves once the first frame is ready. */
export async function openStage(host: HTMLElement, scene: Scene, float: Float, gone: () => boolean): Promise<{ interval(): number; frame(dt: number): void; resize(): void; close(): void } | null> {
  const st = getStage(), old = kept.get(scene);
  let view: View;
  if (old) { clearTimeout(old.timer); kept.delete(scene); view = old.view; }
  else {
    const cast = await loadCast();
    if (gone()) return null;
    view = scene.kind === "bout" ? new BoutView(st.renderer, cast, scene as ArenaScene) : new PortraitView(st.renderer, cast, scene as PortraitScene);
    if (!st.canvas.isConnected) { const b = host.getBoundingClientRect(); st.size(Math.max(1, b.width), Math.max(1, b.height)); }
    try { await view.ready; await warm(st.renderer, view, gone); } catch (e) { view.dispose(); throw e; }
    if (gone()) { view.dispose(); return null; }
    [...kept.keys()].forEach(drop);
  }
  view.float = float;
  let w = 1, h = 1;
  const resize = () => { const r = host.getBoundingClientRect(); w = Math.max(1, r.width); h = Math.max(1, r.height); st.size(w, h); view.aspect(w / h); };
  host.appendChild(st.canvas);
  resize();
  st.rest();
  scene.view = view;
  return {
    resize,
    interval: () => st.interval,
    frame(dt) { if (st.canvas.parentElement !== host) return; view.present(dt); st.renderer.render(view.scene, view.camera); st.pace(dt, w, h); },
    close() {
      if (st.canvas.parentElement === host) st.canvas.remove();
      view.float = () => {};
      kept.set(scene, { view, timer: window.setTimeout(() => { if (scene.view === view) scene.view = null; drop(scene); }, 6000) });
    },
  };
}

/* Let the page react between steps. Not setTimeout: background tabs only get one of those a second. */
const pipe = new MessageChannel();
const waiting: (() => void)[] = [];
pipe.port1.onmessage = () => waiting.shift()?.();
const breathe = () => new Promise<void>((r) => { waiting.push(r); pipe.port2.postMessage(0); });
const mapsOf = (root: T.Object3D) => {
  const maps = new Set<T.Texture>();
  root.traverse((o) => { for (const m of [(o as T.Mesh).material].flat()) if (m) for (const v of Object.values(m)) if (v instanceof T.Texture && !v.isRenderTargetTexture) maps.add(v); });
  return maps;
};
let napping = false;
/** Wait until the graphics chip has caught up, without holding the page: resizing or reading a canvas with work queued blocks everything. */
async function drained(r: T.WebGLRenderer) {
  const gl = r.getContext() as WebGL2RenderingContext, sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!sync) return;
  gl.flush();
  const end = performance.now() + 4000;
  // Poll gently, unless this window is behind another one: timers then only fire once a second.
  while (!gl.isContextLost() && performance.now() < end && gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED) {
    if (napping) { await breathe(); continue; }
    const t = performance.now();
    await new Promise((done) => setTimeout(done, 4));
    napping = performance.now() - t > 400;
  }
  gl.deleteSync(sync);
}
/** Get newcomers ready while the old picture keeps moving, so swapping them in is seamless. */
async function rehearse(r: T.WebGLRenderer, groups: T.Object3D[], view: View) {
  for (const g of groups) {
    for (const t of mapsOf(g)) { r.initTexture(t); await breathe(); }
    await r.compileAsync(g, view.camera, view.scene).catch(() => {});
    await drained(r);
  }
}
/** Upload textures one at a time and let shaders compile in the background. */
async function warm(r: T.WebGLRenderer, view: View, gone: () => boolean) {
  napping = false;
  for (const t of mapsOf(view.scene)) { if (gone()) return; r.initTexture(t); await breathe(); }
  view.update(1 / 60);
  // One object at a time, not in one long stall. Graphics drivers finish a
  // shader only when it first draws, so each is also drawn once, into a corner
  // of the hidden canvas.
  const all: T.Object3D[] = [];
  view.scene.traverse((o) => { if ((o instanceof T.Mesh || o instanceof T.Points) && o.visible) all.push(o); });
  for (const o of all) { if (gone()) return; r.compile(o, view.camera, view.scene); await breathe(); }
  await r.compileAsync(view.scene, view.camera).catch(() => {});
  await drained(r);
  all.forEach((o) => { o.visible = false; });
  r.setScissorTest(true); r.setScissor(0, 0, 8, 8);
  try { for (const o of all) { if (gone()) break; o.visible = true; r.render(view.scene, view.camera); o.visible = false; await drained(r); } }
  finally { r.setScissorTest(false); all.forEach((o) => { o.visible = true; }); }
}

/** Put a boxer and the gym in the browser's cache, at low priority, without unpacking anything. */
export async function fetchAhead() {
  for (const u of ["/fighters/cast.json", "/fighters/cast.pack", "/fighters/moves-m.json", "/fighters/moves-m.pack", "/venues/boxing-env.pack", "/venues/boxing-s.webp", "/venues/crowd.webp"])
    await fetch(asset(u), { priority: "low" }).then((r) => r.arrayBuffer()).catch(() => {});
}

abstract class View implements SceneView {
  readonly scene = new T.Scene();
  readonly camera = new T.PerspectiveCamera(40, 1.8, 0.05, 250);
  ready: Promise<void> = Promise.resolve();
  float: Float = () => {};
  protected ratio = 1.8;
  private safe: Safe = { top: 0, right: 0, bottom: 0, left: 0 };
  aspect(a: number) { this.ratio = a; this.camera.aspect = a; this.camera.updateProjectionMatrix(); }
  /** Glide (or cut, with `dt` = 1) to the part of the picture the interface leaves free. */
  protected keep(to: Safe, dt: number) { const k = clamp(dt * 6); for (const e of ["top", "right", "bottom", "left"] as const) this.safe[e] += (to[e] - this.safe[e]) * k; }
  /** Frame the action in the free area; widened on tall screens so both fighters stay in shot. */
  protected lens(fov: number, needs: number) {
    const { top, right, bottom, left } = this.safe, W = 1000 * this.ratio, H = 1000;
    const half = Math.max(Math.tan((fov * Math.PI) / 360) / (1 - (top + bottom) * 0.85), needs / (this.ratio * (1 - left - right)));
    this.camera.fov = (Math.atan(half) * 360) / Math.PI;
    this.camera.setViewOffset(W, H, ((right - left) / 2) * W, ((bottom - top) / 2) * H, W, H);
  }
  abstract update(dt: number): void;
  present(_dt: number) {}
  dispose() {}
}

/* ── A bout ─────────────────────────────────────────────────── */
class BoutView extends View {
  private f: Partial<Record<Side, Fighter>> = {}; private mates: Partial<Record<Side, Fighter>> = {};
  private venue: Venue | null = null; private spec: VenueSpec;
  private spray = new Spray(); private arrows: { g: T.Group; from: T.Vector3; to: T.Vector3; t: number; len: number; arc: number }[] = [];
  private shake = 0; private push = 0; private slowmo = 0; private flash = 0; private t = 0; private cut = 0;
  private look = new T.Vector3(0, 1, 0); private eye = new T.Vector3(0, 1.4, 4);
  private cast: Cast; private r: T.WebGLRenderer; private s: ArenaScene; private accent = "";
  private token = 0; private keyPower = 1; private dead = false; private tier = 0;

  constructor(r: T.WebGLRenderer, cast: Cast, s: ArenaScene) {
    super();
    this.r = r; this.cast = cast; this.s = s; this.spec = VENUES[s.sport];
    this.scene.add(this.spray.points);
    this.venue = spareVenue(s);
    if (this.venue) { this.tier = s.tier; this.accent = s.venueAccent; this.scene.add(this.venue.group); }
    this.ready = this.build();
  }
  private suits(s: ArenaScene) { return this.spec === VENUES[s.sport] && this.tier === s.tier && this.accent === s.venueAccent; }
  /** Hand the venue over to the next bout's view. */
  lend(s: ArenaScene): Venue | null { const v = this.venue; if (!v || !this.suits(s)) return null; this.scene.remove(v.group); this.venue = null; return v; }
  private async build() {
    const token = ++this.token, s = this.s, sport = s.sport, spec = VENUES[sport];
    const make = (c: Corner, alt: boolean) => Fighter.create(this.cast, { style: c.style, color: c.color, sport, alt });
    const same = s.corners.L.style === s.corners.R.style;
    const [l, r, ml, mr, venue] = await Promise.all([
      make(s.corners.L, false), make(s.corners.R, same),
      s.bench.L ? make(s.bench.L, s.bench.L.style === s.corners.L.style) : null, s.bench.R ? make(s.bench.R, s.bench.R.style !== s.corners.L.style) : null,
      this.venue && this.suits(s) ? this.venue : buildVenue(sport, s.venueAccent, { small: small(), crowd: true, grand: s.tier >= 3 }),
    ]);
    const next = [l, r, ml, mr].filter((x): x is Fighter => !!x);
    if (this.f.L && !this.dead) await rehearse(this.r, venue === this.venue ? next.map((f) => f.group) : [venue.group, ...next.map((f) => f.group)], this);
    if (token !== this.token || this.dead) { next.forEach((f) => f.dispose()); if (venue !== this.venue) venue.dispose(); return; }
    [this.f.L, this.f.R, this.mates.L, this.mates.R].forEach((f) => { if (f) { this.scene.remove(f.group); f.dispose(); } });
    if (this.venue !== venue) { if (this.venue) { this.scene.remove(this.venue.group); this.venue.dispose(); } this.venue = venue; this.scene.add(venue.group); }
    this.spec = spec; this.tier = s.tier; this.accent = s.venueAccent;
    this.keyPower = venue.key.intensity;
    this.scene.environment = venue.env; this.scene.environmentIntensity = spec.env; this.scene.environmentRotation.y = spec.photo.yaw;
    this.f = { L: l, R: r }; this.mates = { L: ml ?? undefined, R: mr ?? undefined };
    l.foe = r; r.foe = l;
    next.forEach((f) => this.scene.add(f.group));
    this.marks();
    if (s.winner) this.win(s.winner);
    (["L", "R"] as const).forEach((x) => { if (s.down[x]) this.f[x]!.fall(); });
    if (s.introMs) this.intro(s.introAt);
  }
  private marks() {
    const g = this.spec.gap / 2;
    (["L", "R"] as const).forEach((side) => {
      const k = side === "L" ? -1 : 1, f = this.f[side], m = this.mates[side];
      if (f) { f.group.visible = true; f.group.position.set(k * g, 0, 0); f.group.rotation.y = -k * Math.PI * 0.5; f.distance = this.spec.gap; f.group.updateMatrixWorld(true); }
      if (m) { m.group.position.set(k * (g + (this.s.sport === "archery" ? 1.0 : 1.25)), 0, this.s.sport === "boxing" ? -1.45 : -1.6); m.group.rotation.y = -k * 0.75; m.setMode("watch", 0); }
    });
  }

  attack(by: Side, kind: AttackKind, release: number, impact: number) {
    const a = this.f[by], d = this.f[other(by)];
    if (!a || !d) return;
    a.attack(kind, impact, release);
    if (this.s.sport === "archery") {
      const from = a.group.localToWorld(new T.Vector3(0, 1.42, 0.55)), to = d.chestPos(new T.Vector3());
      for (let i = 0; i < (kind === "special" ? 3 : 1); i++) {
        const g = arrow(kitColor(this.s.corners[by].color)); g.visible = false; this.scene.add(g);
        const t = to.clone(); t.y += i * 0.12 - (i ? 0.18 : 0); t.z += i * 0.03;
        this.arrows.push({ g, from, to: t, t: -release - i * 0.018, len: impact - release, arc: kind === "hook" ? 1.1 : kind === "special" ? 0.25 + i * 0.2 : 0.06 });
      }
    }
  }
  impact({ by, kind, dmg, heavy, ko }: ImpactInfo) {
    const a = this.f[by], d = this.f[other(by)];
    if (!a || !d) return;
    const big = kind === "special" || ko, power = big ? 1.1 : heavy ? 0.75 : 0.35;
    d.hit(kind, power, ko, a);
    const at = kind === "kick" && this.s.sport === "boxing" || this.s.sport === "fencing" || this.s.sport === "archery" ? d.chestPos(new T.Vector3()) : d.headPos(new T.Vector3());
    const dir = by === "L" ? 1 : -1;
    if (this.s.sport === "fencing") this.spray.burst(at, dir, big ? 34 : 14, "spark"); else this.spray.burst(at, dir, big ? 60 : heavy ? 34 : 14, this.s.sport === "archery" ? "dust" : "sweat");
    if (!CALM) { this.shake = Math.max(this.shake, big ? 1 : heavy ? 0.5 : 0.18); this.push = Math.max(this.push, big ? 1 : heavy ? 0.5 : 0.12); }
    this.flash = Math.max(this.flash, big ? 1 : heavy ? 0.35 : 0);
    if (ko) this.slowmo = 0.75;
    this.pop(`−${Math.round(dmg)}`, at, big ? "s-dmg s-dmg-big" : heavy ? "s-dmg s-dmg-heavy" : "s-dmg");
    if (ko) this.float("K.O.", 0.5, 0.42, "s-ko");
  }
  stumble(by: Side, dmg: number, ko: boolean) {
    const f = this.f[by]; if (!f) return;
    f.stumble(ko);
    this.pop(dmg > 0 ? `MISS −${Math.round(dmg)}` : "MISS", f.headPos(new T.Vector3()), "s-dmg s-miss");
    if (ko) { this.float("K.O.", 0.5, 0.42, "s-ko"); this.flash = 1; }
  }
  flinch() {}
  win(side: Side) { const f = this.f[side]; if (f && !f.down) f.setMode("win"); this.mates[side]?.setMode("win"); }
  reset() { this.f.L?.reset(); this.f.R?.reset(); this.mates.L?.setMode("watch"); this.mates.R?.setMode("watch"); this.arrows.forEach((a) => this.scene.remove(a.g)); this.arrows = []; this.marks(); }
  recast() { void this.build(); }

  private pop(text: string, at: T.Vector3, cls: string) { const p = at.clone().add(new T.Vector3(0, 0.22, 0)).project(this.camera); this.float(text, clamp(p.x * 0.5 + 0.5, 0.06, 0.94), clamp(0.5 - p.y * 0.5, 0.08, 0.9), cls); }

  /** Ring walk: `k` runs 0..1 over the whole introduction. */
  private intro(k: number) {
    const { L, R } = this.f; if (!L || !R) return;
    const shot = introShot(k), sp = this.s.sport, secs = this.s.introMs / 1000;
    // Leave room for the name card: beside the fighter, or below on tall screens.
    const wide = this.ratio > 1.15, room: Safe = { top: 0, right: wide && shot === "R" ? 0.24 : 0, bottom: wide ? (shot === "both" ? 0.24 : 0) : 0.36, left: wide && shot === "L" ? 0.24 : 0 };
    this.keep(room, 1);
    if (shot !== "both") {
      const [a, b] = shot === "L" ? [L, R] : [R, L], start = shot === "L" ? 0 : INTRO.left, span = INTRO.left;
      const t = ((k - start) / span) * span * secs, u = clamp((k - start) / span), side = shot === "L" ? -1 : 1;
      b.group.visible = false; a.group.visible = true;
      const from = sp === "boxing" ? -1.5 : -2.4, z = from + t * 0.98;
      a.walked = t * 1.06;
      if (a.mode !== "walk") { a.setMode("walk", 0); a.update(0.001); } // in step from the first frame
      a.group.position.set(side * 0.35 * (1 - u), 0, z); a.group.rotation.y = -side * 0.05;
      // Low tracking shot that rises to a close-up.
      const d = 2.75 - 1.05 * ease(u);
      this.eye.set(side * (0.75 - 0.35 * u), 0.72 + 0.78 * ease(u), z + d);
      this.look.set(a.group.position.x * 0.8 + side * -0.12, 1.02 + 0.40 * ease(u), z);
      this.lens(40, 0.30);
    } else {
      const u = clamp((k - INTRO.right) / (1 - INTRO.right));
      if (this.cut !== 3) { this.cut = 3; this.marks(); this.flash = Math.max(this.flash, 0.7); [L, R].forEach((f) => { f.setMode("stare", 0); f.update(0.001); }); }
      const close = sp === "archery" ? 1 : 0.34 / (this.spec.gap / 2);
      L.group.position.x = (-this.spec.gap / 2) * close; R.group.position.x = -L.group.position.x;
      const c = this.spec.cam, ang = (0.55 - 0.55 * ease(u)) * (CALM ? 0 : 1), dist = sp === "archery" ? c.z : 1.75 + 0.45 * ease(u);
      this.eye.set(Math.sin(ang) * dist, 1.5, Math.cos(ang) * dist); this.look.set(0, sp === "archery" ? c.look : 1.42, 0);
      this.lens(sp === "archery" ? c.fov : 36, sp === "archery" ? 0.48 : 0.36);
    }
    const y = CALM ? 0 : 0.006;
    this.camera.position.copy(this.eye).add(new T.Vector3(Math.sin(this.t * 1.7) * y * 2, Math.sin(this.t * 2.3) * y, 0));
    this.camera.lookAt(this.look);
  }

  update(dt: number) {
    if (this.slowmo > 0) { this.slowmo -= dt; dt *= CALM ? 1 : 0.38; }
    this.t += dt;
    const { L, R } = this.f, v = this.venue; if (!L || !R || !v) return;
    const s = this.s;
    if (s.introMs) this.cut = Math.max(this.cut, 1);
    L.group.updateMatrixWorld(true); R.group.updateMatrixWorld(true);
    L.update(dt); R.update(dt); this.mates.L?.update(dt); this.mates.R?.update(dt);
    this.spray.update(dt);
    this.arrows = this.arrows.filter((a) => {
      a.t += dt; const k = a.t / a.len;
      a.g.visible = k >= 0;
      if (k >= 1) { this.scene.remove(a.g); return false; }
      const at = (u: number) => a.from.clone().lerp(a.to, u).setY(a.from.y + (a.to.y - a.from.y) * u + a.arc * 4 * u * (1 - u));
      const p = at(clamp(k)); a.g.position.copy(p); a.g.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), at(clamp(k) + 0.02).sub(p).normalize());
      return true;
    });
    if (!s.introMs && this.cut) { this.cut = 0; this.marks(); L.setMode("fight"); R.setMode("fight"); }
    // Winner turns to the crowd.
    if (s.winner) { const f = this.f[s.winner]!, k = s.winner === "L" ? 1 : -1; if (!f.down) f.group.rotation.y += (k * 0.45 - f.group.rotation.y) * Math.min(1, dt * 4); }
    this.shake *= Math.exp(-dt * 7); this.push *= Math.exp(-dt * 2.6); this.flash *= Math.exp(-dt * 9);
    v.crowd?.update(dt, s.excitement, this.flash * 1.5);
    const walk = s.introMs && s.introAt < INTRO.right;
    const tint = walk ? 0.62 : 1, now = v.photo.material as T.MeshBasicMaterial;
    now.color.setScalar(this.spec.photo.dim * (tint + this.flash * 0.35));
    v.key.intensity = this.keyPower * (1 + this.flash * 0.5);
    this.scene.environmentIntensity = this.spec.env * tint;
  }
  present(dt: number) {
    if (!this.f.L) return;
    if (this.s.introMs) { this.intro(this.s.introAt); return; }
    this.keep(this.s.safe, dt);
    const c = this.spec.cam, w = this.s.winner, sway = CALM ? 0 : 1;
    // After a KO, keep both the winner and the fallen in the picture.
    const wx = w ? (w === "L" ? 1 : -1) * (this.s.down[other(w)] ? 0.32 : -this.spec.gap * 0.3) : 0;
    const eye = new T.Vector3(Math.sin(this.t * 0.23) * 0.16 * sway + wx * 0.8, c.y + Math.sin(this.t * 0.31) * 0.03 * sway - this.push * 0.05, c.z - this.push * 0.38 - (w && !this.s.down[other(w)] ? c.z * 0.14 : 0));
    this.eye.lerp(eye, clamp(dt * 5)); this.look.lerp(new T.Vector3(wx, c.look, 0), clamp(dt * 5));
    const j = this.shake * 0.028;
    this.camera.position.copy(this.eye).add(new T.Vector3((Math.random() - 0.5) * j, (Math.random() - 0.5) * j, 0));
    this.camera.lookAt(this.look);
    this.camera.rotateZ((Math.random() - 0.5) * j * 0.35);
    this.lens(c.fov, (this.spec.gap / 2 + 0.62) / c.z);
  }
  dispose() { this.dead = true; this.token++; [this.f.L, this.f.R, this.mates.L, this.mates.R].forEach((f) => f?.dispose()); this.venue?.dispose(); this.spray.dispose(); }
}

/* ── One fighter, posing ────────────────────────────────────── */
class PortraitView extends View {
  private f: Fighter | null = null; private token = 0; private t = 0; private r: T.WebGLRenderer; private cast: Cast; private s: PortraitScene; private next = 2.2; private n = 0; private dead = false;
  private floor: T.Mesh; private env: { dispose(): void } | null = null;
  constructor(r: T.WebGLRenderer, cast: Cast, s: PortraitScene) {
    super();
    this.r = r; this.cast = cast; this.s = s;
    this.scene.background = null;
    const key = new T.SpotLight("#fff1df", 60, 12, 0.6, 0.8, 1.7); key.position.set(1.8, 3.6, 3); key.target.position.set(0, 0.9, 0); key.castShadow = quality().shadow > 0; key.shadow.mapSize.setScalar(1024); key.shadow.bias = -0.0004; key.shadow.normalBias = 0.012;
    const rich = quality().rich;
    const rimA = new T.SpotLight("#9fc4ff", 60, 10, 0.7, 0.8, 1.7); rimA.position.set(-2.4, 2.8, -2.2); rimA.target.position.set(0, 1.1, 0);
    const rimB = new T.SpotLight(s.accent, 50, 10, 0.7, 0.8, 1.7); rimB.position.set(2.6, 2.4, -2); rimB.target.position.set(0, 1.1, 0);
    this.floor = new T.Mesh(new T.CircleGeometry(1.25, 64), new T.MeshStandardMaterial({ color: "#1a1b20", roughness: 0.45, metalness: 0.2 }));
    this.floor.rotation.x = -Math.PI / 2; this.floor.receiveShadow = true;
    this.scene.add(key, key.target, rimA, rimA.target, this.floor);
    if (rich) this.scene.add(rimB, rimB.target);
    this.ready = this.build();
  }
  private async build() {
    const token = ++this.token, s = this.s;
    const [f, v] = await Promise.all([Fighter.create(this.cast, { style: s.style, color: s.color, sport: s.sport }), this.scene.environment ? null : buildVenue("boxing", s.accent, { small: true, crowd: false })]);
    if (this.f && !this.dead) await rehearse(this.r, [f.group], this);
    if (token !== this.token || this.dead) { f.dispose(); v?.dispose(); return; }
    if (v) { this.scene.environment = v.env; this.scene.environmentIntensity = 0.35; this.env = v; }
    if (this.f) { this.scene.remove(this.f.group); this.f.dispose(); }
    this.f = f; this.scene.add(f.group);
    f.group.rotation.y = s.sport === "archery" ? 0.75 : s.sport === "fencing" ? 0.7 : 0.42; f.distance = 1.1;
    f.group.position.z = s.sport === "fencing" ? -0.1 : 0;
    // A bout is probably next: fetch its venue while they pick a name.
    window.setTimeout(() => { if (token === this.token && !this.dead) prefetchVenue(s.sport, small(), s.grand); }, 600);
  }
  recast() { void this.build(); }
  update(dt: number) {
    this.t += dt; const f = this.f; if (!f) return;
    this.next -= dt;
    if (this.next < 0 && !CALM) { const k: AttackKind[] = ["jab", "cross", "hook", "uppercut", "kick", "special"]; f.attack(k[this.n++ % k.length]!, 0.24, 0.2); this.next = 2.4; }
    f.update(dt);
  }
  present(dt: number) {
    this.keep(this.s.safe, dt || 1);
    const wide = this.s.sport === "fencing" || this.s.sport === "archery";
    this.camera.position.set(Math.sin(this.t * 0.3) * 0.25, 1.25, wide ? 4.5 : 3.7); this.camera.lookAt(0, 0.93, 0); this.lens(33, wide ? 0.24 : 0.2);
  }
  dispose() { this.dead = true; this.f?.dispose(); this.env?.dispose(); this.floor.geometry.dispose(); }
}

/* ── Sweat, chalk and sparks ────────────────────────────────── */
class Spray {
  readonly points: T.Points; private n = 220; private at = 0;
  private pos = new Float32Array(this.n * 3); private vel = new Float32Array(this.n * 3); private life = new Float32Array(this.n * 2); private col = new Float32Array(this.n * 3);
  constructor() {
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.BufferAttribute(this.pos, 3)); g.setAttribute("life", new T.BufferAttribute(this.life, 2)); g.setAttribute("color", new T.BufferAttribute(this.col, 3));
    const m = new T.ShaderMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending,
      vertexShader: "attribute vec2 life; attribute vec3 color; varying float vA; varying vec3 vC; void main() { vA = clamp(life.x / max(life.y, 0.001), 0.0, 1.0); vC = color; vec4 p = modelViewMatrix * vec4(position, 1.0); gl_PointSize = (vA > 0.0 ? 1.0 : 0.0) * 16.0 / -p.z; gl_Position = projectionMatrix * p; }",
      fragmentShader: "varying float vA; varying vec3 vC; void main() { float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(vC, vA * smoothstep(0.5, 0.0, d)); }" });
    this.points = new T.Points(g, m); this.points.frustumCulled = false;
  }
  burst(at: T.Vector3, dir: number, n: number, kind: "sweat" | "spark" | "dust") {
    if (CALM) return;
    for (let i = 0; i < n; i++) {
      const k = this.at = (this.at + 1) % this.n, sp = (kind === "spark" ? 3.4 : 2.1) * (0.25 + Math.random()), a = (Math.random() - 0.5) * 2.2, b = (Math.random() - 0.3) * 1.6;
      at.toArray(this.pos, k * 3);
      this.vel.set([dir * sp * Math.cos(a), sp * b * 0.8, sp * Math.sin(a) * 0.8], k * 3);
      const life = (kind === "spark" ? 0.3 : 0.5) * (0.5 + Math.random()); this.life.set([life, life], k * 2);
      this.col.set(kind === "spark" ? [1.6, 1.1, 0.5] : kind === "dust" ? [0.5, 0.46, 0.38] : [0.62, 0.68, 0.76], k * 3);
    }
  }
  update(dt: number) {
    for (let i = 0; i < this.n; i++) {
      if (this.life[i * 2]! <= 0) continue;
      this.life[i * 2]! -= dt; this.vel[i * 3 + 1]! -= 6.5 * dt;
      for (let c = 0; c < 3; c++) this.pos[i * 3 + c]! += this.vel[i * 3 + c]! * dt;
    }
    for (const a of Object.values(this.points.geometry.attributes)) (a as T.BufferAttribute).needsUpdate = true;
  }
  dispose() { this.points.geometry.dispose(); (this.points.material as T.Material).dispose(); }
}
