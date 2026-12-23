import * as T from "three";
import type { AttackKind, FightStyle, Sport } from "../game/rules";
import { texture, type Cast, type Moves, type RigId } from "./cast";
import { quality } from "./quality";
import { Body, clamp, ease, mixTargets, Pose, type Targets, type Vec } from "./body";

/* One athlete: looks, kit, movement and how they react to being hit. */

/* ── Who fights in which style ── */
interface Look { rig: RigId; head: 1 | 2 | 3 | 4; bulk: number; mask?: boolean; locks?: boolean }
const LOOKS: Record<FightStyle, [Look, Look]> = {
  boxer:   [{ rig: "m", head: 1, bulk: 1 }, { rig: "m", head: 2, bulk: 1 }],
  kicker:  [{ rig: "f", head: 1, bulk: 1 }, { rig: "m", head: 4, bulk: 0.98 }],
  brawler: [{ rig: "m", head: 4, bulk: 1.05 }, { rig: "m", head: 1, bulk: 1.05 }],
  ninja:   [{ rig: "m", head: 2, bulk: 0.97, mask: true }, { rig: "m", head: 3, bulk: 0.97, mask: true }],
  heavy:   [{ rig: "m", head: 3, bulk: 1.1, locks: true }, { rig: "m", head: 4, bulk: 1.1 }],
};

/* ── Materials ── */
const INK: Record<string, string> = {};
/** Pure ink colours look like plastic under stage lights; cloth and leather are deeper. */
export const kitColor = (hex: string) => {
  if (INK[hex]) return new T.Color(INK[hex]);
  const c = new T.Color(hex), h = { h: 0, s: 0, l: 0 };
  c.getHSL(h);
  c.setHSL(h.h, h.s * 0.92, clamp(h.l, 0.06, 0.42));
  INK[hex] = `#${c.getHexString()}`;
  return c;
};

/** Lacquer and sheen where the device can afford them, the same surface without them elsewhere. */
function glossy({ clearcoat, clearcoatRoughness, sheen, sheenRoughness, specularIntensity, ...plain }: T.MeshPhysicalMaterialParameters): T.MeshStandardMaterial {
  if (!quality().rich) return new T.MeshStandardMaterial(plain);
  const m = new T.MeshPhysicalMaterial(plain);
  if (clearcoat) { m.clearcoat = clearcoat; m.clearcoatRoughness = clearcoatRoughness ?? 0; }
  if (sheen) { m.sheen = sheen; m.sheenRoughness = sheenRoughness ?? 1; }
  if (specularIntensity != null) m.specularIntensity = specularIntensity;
  return m;
}

/** Skin: light bleeds a little red past the shadow edge, and sweat catches the lamps. */
function skin(map: T.Texture, normalMap: T.Texture, tone: [number, number, number] | null, dye?: { mode: "grey" | "blue"; color: T.Color }) {
  const rich = quality().rich, m = glossy({ map, normalMap, roughness: rich ? 0.52 : 0.46, clearcoat: 0.28, clearcoatRoughness: 0.36, specularIntensity: 0.6 });
  if (tone) m.color.setRGB(...(tone.map((v) => v ** 2.2) as [number, number, number]));
  m.onBeforeCompile = (s) => {
    s.uniforms.uDye = { value: dye?.color ?? new T.Color() };
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uDye; float vCloth = 0.0; float vMatte = 0.0;")
      .replace("#include <map_fragment>", `#include <map_fragment>
        vMatte = smoothstep(0.075, 0.03, max(sampledDiffuseColor.r, max(sampledDiffuseColor.g, sampledDiffuseColor.b))); // black trousers, hair
        ${dye ? `{ vec3 c = sampledDiffuseColor.rgb; float hi = max(c.r, max(c.g, c.b)), lo = min(c.r, min(c.g, c.b));
          ${dye.mode === "grey" ? "vCloth = smoothstep(0.16, 0.08, (hi - lo) / max(hi, 0.02)) * smoothstep(0.025, 0.07, hi);" : "vCloth = smoothstep(1.15, 1.6, c.b / max(c.r, 0.004));"}
          diffuseColor.rgb = mix(diffuseColor.rgb, uDye * (${dye.mode === "grey" ? "hi * 2.6" : "hi * 5.0 + 0.12"}), vCloth); }` : ""}`)
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.88, max(vCloth, vMatte));")
      .replace("#include <lights_physical_fragment>", `#include <lights_physical_fragment>${rich ? "\nmaterial.clearcoat *= 1.0 - max(vCloth, vMatte);" : ""}`)
      .replace("#include <opaque_fragment>", `{ float rim = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0);
          outgoingLight += (1.0 - vCloth) * diffuseColor.rgb * vec3(0.9, 0.22, 0.12) * rim * 0.22 * (0.3 + reflectedLight.directDiffuse); }
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => `skin-${dye?.mode ?? ""}`;
  return m;
}
/** Boxing shorts: real folds, dyed in the corner's colour. */
function satin(map: T.Texture, normalMap: T.Texture, ink: T.Color) {
  const m = glossy({ map, normalMap, color: ink.clone().multiplyScalar(1.4), roughness: 0.42, sheen: 0.6, sheenRoughness: 0.4, side: T.DoubleSide });
  m.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace("#include <map_fragment>", "#include <map_fragment>\ndiffuseColor.rgb = diffuse * max(sampledDiffuseColor.rgb, vec3(0.42)); // no maker's logo"); };
  return m;
}
const clothMat = async (color: T.Color | string, o: Partial<T.MeshStandardMaterialParameters> = {}) => {
  const n = await texture("cloth-n", false, true);
  return new T.MeshStandardMaterial({ color, normalMap: n, normalScale: new T.Vector2(0.3, 0.3), roughness: 0.82, side: T.DoubleSide, ...o });
};

/** Hems: the garment's geometry is cut generously and trimmed here to a clean line (bind-pose metres). */
function hem(m: T.MeshStandardMaterial, lo: number, hi: number) {
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying float vRestY;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvRestY = position.y;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vRestY;").replace("#include <map_fragment>", `#include <map_fragment>\nif (vRestY < ${lo.toFixed(4)} || vRestY > ${hi.toFixed(4)}) discard;`);
  };
  m.customProgramCacheKey = () => `hem-${lo}-${hi}`;
  return m;
}

/* ── Moves ── */
type Reaction = { pitch: number; yaw: number; roll: number; fold: number; push: number };
interface ClipMove { clip: string; limb: "hand" | "foot"; side: "L" | "R"; aim: "head" | "body"; gloves: number; hit: Reaction }
const HIT: Record<string, Reaction> = {
  straight: { pitch: -7, yaw: 1.5, roll: 0, fold: -1.5, push: 0.9 }, big: { pitch: -10, yaw: -3, roll: 2, fold: -3, push: 1.5 },
  hook: { pitch: -2, yaw: 11, roll: 6, fold: 0, push: 1 }, up: { pitch: -14, yaw: 1, roll: 0, fold: -5, push: 1.2 },
  body: { pitch: 5, yaw: 0, roll: 0, fold: 8, push: 1.6 }, kick: { pitch: -5, yaw: 8, roll: 8, fold: -3, push: 2.2 },
};
const c = (clip: string, limb: "hand" | "foot", side: "L" | "R", aim: "head" | "body", hit: Reaction): ClipMove => ({ clip, limb, side, aim, gloves: limb === "hand" ? 0.15 : 0.13, hit });
const BOXING: Record<AttackKind, ClipMove[]> = {
  jab: [c("jab", "hand", "L", "head", HIT.straight!), c("jab2", "hand", "L", "head", HIT.straight!)],
  cross: [c("cross", "hand", "R", "head", HIT.big!), c("cross2", "hand", "R", "head", HIT.big!)],
  hook: [c("hook", "hand", "L", "head", HIT.hook!), c("hook2", "hand", "R", "head", { ...HIT.hook!, yaw: -11, roll: -6 })],
  kick: [c("body", "hand", "R", "body", HIT.body!)],
  uppercut: [c("uppercut", "hand", "R", "head", HIT.up!), c("uppercut2", "hand", "R", "head", HIT.up!)],
  special: [c("combo", "hand", "R", "head", { ...HIT.big!, pitch: -14 })],
};
const KUNGFU: Record<AttackKind, ClipMove[]> = {
  jab: [c("punchL", "hand", "L", "head", HIT.straight!), c("punch", "hand", "R", "body", HIT.body!)],
  cross: [c("punch", "hand", "R", "head", HIT.big!), c("chop", "hand", "R", "head", HIT.big!)],
  hook: [c("chop", "hand", "R", "head", HIT.hook!), c("front", "foot", "L", "body", HIT.body!)],
  kick: [c("round", "foot", "R", "head", HIT.kick!), c("roundL", "foot", "L", "head", { ...HIT.kick!, yaw: -8, roll: -8 })],
  uppercut: [c("side", "foot", "R", "body", { ...HIT.body!, push: 2.6 })],
  special: [c("jumpkick", "foot", "R", "head", { ...HIT.kick!, push: 3 })],
};

/* ── Posed stances: fencing, archery, walking, falling ── */
const D = Math.PI / 180;
export const EN_GARDE: Targets = {
  hip: [0, 0.80, -0.04], yaw: 50 * D, pitch: 0, twist: 6 * D, bend: 5 * D, lean: 0, look: 4 * D, nod: 3 * D,
  footL: [0.03, 0, -0.36], footR: [0, 0, 0.30], toeL: 86 * D, toeR: 2 * D, heelL: 0, heelR: 0,
  handR: [-0.06, 1.10, 0.52], handL: [0.24, 1.26, -0.50], elbowR: [-0.45, 0.6, 0.15], elbowL: [0.5, 0.9, -0.6], aimR: [0.0, 0.12, 1], aimL: [0, 0.8, -0.3],
};
const LUNGE: Targets = {
  hip: [0, 0.60, 0.42], yaw: 56 * D, pitch: 6 * D, twist: 12 * D, bend: 10 * D, lean: 0, look: 4 * D, nod: 0,
  footL: [0.03, 0, -0.36], footR: [0, 0, 0.98], toeL: 84 * D, toeR: 0, heelL: 0, heelR: 0,
  handR: [-0.02, 1.27, 1.16], handL: [0.12, 0.92, -0.32], elbowR: [-0.3, 0.8, 0.7], elbowL: [0.4, 0.7, -0.3], aimR: [0, 0.02, 1], aimL: [0, 0.1, -1],
};
const WINDUP: Targets = { ...EN_GARDE, hip: [0, 0.78, -0.10], handR: [-0.22, 1.42, 0.30], aimR: [0.1, 0.75, 0.7], elbowR: [-0.6, 0.9, 0] };
const LOW: Targets = { ...LUNGE, hip: [0, 0.56, 0.36], handR: [-0.08, 1.02, 1.08], aimR: [0.03, 0.22, 1] };
const FLECHE: Targets = { ...LUNGE, hip: [0, 0.82, 0.55], yaw: 40 * D, pitch: 24 * D, footL: [0.06, 0.10, 0.15], heelL: 50 * D, footR: [0, 0, 0.55], heelR: 20 * D, handR: [-0.02, 1.36, 1.28] };

const NOCKED: Targets = {
  hip: [0, 0.875, 0], yaw: -78 * D, pitch: 0, twist: -6 * D, bend: 0, lean: 0, look: 4 * D, nod: 0,
  footL: [0, 0, 0.20], footR: [0.02, 0, -0.22], toeL: -62 * D, toeR: -84 * D, heelL: 0, heelR: 0,
  handL: [0.0, 1.16, 0.62], handR: [-0.02, 1.12, 0.36], elbowL: [0.5, 1.0, 0.3], elbowR: [-0.7, 1.0, -0.2], aimL: [-0.1, 0.5, 0.9],
};
const DRAWN: Targets = { ...NOCKED, twist: -10 * D, handL: [0, 1.44, 0.72], handR: [-0.03, 1.47, 0.10], elbowL: [0.4, 1.2, 0.3], elbowR: [-0.25, 1.62, -0.9], aimL: [0, 0.55, 0.85], aimR: [0, 0, 1] };
const LOOSED: Targets = { ...DRAWN, handR: [-0.08, 1.45, -0.12], handL: [0.02, 1.40, 0.74], elbowR: [-0.3, 1.55, -0.9] };

/** Head-up, loose-shouldered ring walk. `d` = metres walked. */
export function walkPose(d: number, kit: Sport): Targets {
  const stride = 1.36, ph = (d / stride) * Math.PI * 2;
  const foot = (p: number): { z: number; y: number; h: number } => {
    const f = ((p / (2 * Math.PI)) % 1 + 1) % 1;
    if (f < 0.6) return { z: 0.30 - (f / 0.6) * 0.30 * 2 * 0.998 - 0, y: 0, h: f > 0.42 ? ease((f - 0.42) / 0.18) * 0.75 : f < 0.07 ? -0.32 * (1 - f / 0.07) : 0 };
    const s = (f - 0.6) / 0.4;
    return { z: -0.30 + 0.60 * ease(s), y: 0.10 * Math.sin(Math.PI * s), h: s < 0.55 ? 0.75 * (1 - s / 0.55) : -0.32 * ((s - 0.55) / 0.45) };
  };
  const l = foot(ph), r = foot(ph + Math.PI), sw = Math.sin(ph + 0.9), up = Math.cos(2 * ph + 0.4);
  const fists = kit === "boxing" || kit === "kungfu";
  return {
    hip: [-0.022 * sw, 0.862 + 0.016 * up, 0], yaw: 0.10 * sw, pitch: 0.02, twist: -0.24 * sw, bend: 0.05, lean: 0.03 * sw, look: 0, nod: 0.02 + 0.02 * up,
    footL: [0.09, l.y, l.z], footR: [-0.09, r.y, r.z], toeL: 0.14, toeR: -0.14, heelL: l.h, heelR: r.h,
    handL: fists ? [0.24, 0.98 + 0.05 * -sw, 0.24 - 0.20 * sw] : [0.29, 0.83 + 0.04 * Math.abs(sw), 0.04 - 0.22 * sw],
    handR: fists ? [-0.24, 0.98 + 0.05 * sw, 0.24 + 0.20 * sw] : [-0.29, 0.83 + 0.04 * Math.abs(sw), 0.04 + 0.22 * sw],
    elbowL: [0.42, 0.95, -0.5], elbowR: [-0.42, 0.95, -0.5],
  };
}
/** Standing tall for the face-off. */
export const STARE: Targets = {
  hip: [0, 0.885, 0], yaw: 0.05, pitch: 0, twist: 0.02, bend: 0.03, lean: 0, look: 0, nod: 0.07,
  footL: [0.13, 0, 0.05], footR: [-0.13, 0, -0.05], toeL: 0.22, toeR: -0.3, heelL: 0, heelR: 0,
  handL: [0.27, 0.86, 0.10], handR: [-0.27, 0.86, 0.10], elbowL: [0.5, 1.0, -0.4], elbowR: [-0.5, 1.0, -0.4],
};
const LYING: Targets = {
  hip: [0, 0.885, 0], yaw: 0.06, pitch: 0.05, twist: 0.16, bend: -0.05, lean: 0.06, look: 0.75, nod: -0.12,
  footL: [0.20, 0.0, -0.05], footR: [-0.17, 0.10, 0.02], toeL: 0.7, toeR: -0.5, heelL: 0.55, heelR: 0.6,
  handL: [0.66, 1.34, 0.05], handR: [-0.50, 0.96, 0.07], elbowL: [0.8, 0.9, 0.02], elbowR: [-0.9, 1.2, 0.02],
};

type Keys = [number, Targets][]; // [seconds from start, pose]
const track = (keys: Keys, t: number): Targets => {
  if (t <= keys[0]![0]) return keys[0]![1];
  for (let i = 1; i < keys.length; i++) if (t <= keys[i]![0]) { const [a, A] = keys[i - 1]!, [b, B] = keys[i]!; return mixTargets(A, B, ease((t - a) / (b - a))); }
  return keys.at(-1)![1];
};

/** Damped spring that a blow kicks and the body pulls back. */
class Spring {
  x = 0; v = 0; private k: number; private d: number;
  constructor(k: number, d: number) { this.k = k; this.d = d; }
  step(dt: number) { for (let i = 0, n = Math.ceil(dt / 0.008); i < n; i++) { const h = dt / n; this.v += (-this.k * this.x - this.d * this.v) * h; this.x += this.v * h; } } }

const REACH = new T.Sphere(new T.Vector3(0, 1, 0), 1.6);
const blobShape = new T.PlaneGeometry(1.25, 1.0);
let blobMat: T.MeshBasicMaterial | null = null;
function blobInk() {
  if (blobMat) return blobMat;
  const cv = document.createElement("canvas"); cv.width = cv.height = 64;
  const c = cv.getContext("2d")!, g = c.createRadialGradient(32, 32, 2, 32, 32, 31);
  g.addColorStop(0, "rgba(0,0,0,0.7)"); g.addColorStop(1, "rgba(0,0,0,0)"); c.fillStyle = g; c.fillRect(0, 0, 64, 64);
  return (blobMat = new T.MeshBasicMaterial({ map: new T.CanvasTexture(cv), transparent: true, depthWrite: false }));
}

const X = new T.Vector3(1, 0, 0), Y = new T.Vector3(0, 1, 0), Z = new T.Vector3(0, 0, 1);

export class Fighter {
  readonly group = new T.Group();
  readonly body: Body;
  /** 1 = left corner (faces +X), -1 = right corner. */
  foe: Fighter | null = null;
  distance = 1;
  mode: "fight" | "walk" | "stare" | "win" | "idle" | "watch" = "fight";
  walked = 0;
  private pose: Pose; private from: Pose; private tmp: Pose;
  private fadeT = 1; private fadeLen = 0.1;
  private clock = Math.random() * 5;
  private act: { t: number; impact: number; move?: ClipMove; keys?: Keys; rate: number; start: number; len: number; slide: number } | null = null;
  private neck = { p: new Spring(260, 15), y: new Spring(260, 15), r: new Spring(260, 15) };
  private torso = { p: new Spring(130, 13), y: new Spring(130, 13) };
  private back = new Spring(42, 11); private dip = new Spring(120, 14);
  private fallT = -1; private stumbleT = -1;
  private turnN = 0;
  private winClip = "cheer";
  bow: Bow | null = null;
  /** Stand-in for a real shadow on slow devices. */
  private blob: T.Mesh | null = null;
  private disposables: { dispose(): void }[] = [];

  readonly look: Look; readonly sport: Sport;
  private constructor(cast: Cast, moves: Moves, look: Look, sport: Sport) {
    this.look = look; this.sport = sport;
    this.body = new Body(cast.rigs[look.rig], moves);
    const n = this.body.n;
    this.pose = new Pose(n).copy(this.body.rest); this.from = new Pose(n).copy(this.body.rest); this.tmp = new Pose(n).copy(this.body.rest);
    this.group.add(this.body.bones[0]!);
    this.group.scale.set(look.bulk, 1 + (look.bulk - 1) * 0.35, look.bulk);
  }

  static async create(cast: Cast, o: { style: FightStyle; color: string; sport: Sport; alt?: boolean }): Promise<Fighter> {
    const look = LOOKS[o.style][o.alt ? 1 : 0], f = new Fighter(cast, await cast.moves(look.rig), look, o.sport), ink = kitColor(o.color);
    const add = (part: string, mat: T.Material) => {
      const m = new T.SkinnedMesh(cast.geometry(part), mat);
      m.bind(f.body.skeleton, new T.Matrix4());
      m.castShadow = m.receiveShadow = quality().shadow > 0;
      m.frustumCulled = false;
      // Known in advance: three.js would otherwise pose every vertex on the processor to find it.
      m.boundingSphere = REACH;
      f.group.add(m);
      f.disposables.push(mat);
      return m;
    };
    const F = look.rig === "f", clothes: Promise<unknown>[] = [];
    const tone = F ? null : cast.tones[look.head]!;
    const fencing = o.sport === "fencing";
    const wear = async (part: string, mat: Promise<T.Material> | T.Material) => { add(part, await mat); };
    const both = (a: string, b: string) => Promise.all([texture(a), texture(b, false)]);
    if (F) {
      clothes.push(both("lady", "lady-n").then(([m, n]) => add(fencing ? "handsF" : "lady", skin(m, n, null, { mode: "grey", color: ink }))));
      if (!fencing) clothes.push(both("ladyHead", "ladyHead-n").then(([m, n]) => add("ladyHead", skin(m, n, null))), texture("ladyHair").then((m) => add("ladyHair", new T.MeshStandardMaterial({ map: m, alphaTest: 0.35, side: T.DoubleSide, roughness: 0.55 }))));
      else clothes.push(both("ladyHead", "ladyHead-n").then(([m, n]) => add("ladyHead", skin(m, n, null))));
    } else {
      const sporty = o.sport === "archery";
      clothes.push(
        both(sporty ? "sport" : "bare", sporty ? "sport-n" : "bare-n").then(([m, n]) => add(sporty ? "sport" : fencing ? "hands" : "bare", skin(m, n, tone, sporty ? { mode: "blue", color: ink } : undefined))),
        both(`head${look.head}`, `head${look.head}-n`).then(([m, n]) => add(sporty ? "sportHead" : "bareHead", skin(m, n, null))),
      );
      if (look.locks && !fencing) clothes.push(texture("locks").then((m) => add("locks", new T.MeshStandardMaterial({ map: m, alphaTest: 0.35, side: T.DoubleSide, roughness: 0.75 }))));
      if (look.mask && !fencing) clothes.push(wear("mask", clothMat("#121214", { roughness: 0.92, normalScale: new T.Vector2(0.1, 0.1) }).then((m) => hem(m, 1.515, 1.652))));
      if (o.sport === "boxing") clothes.push(Promise.all([texture("sport"), texture("sport-n", false)]).then(([m, n]) => add("shorts", satin(m, n, ink))), wear("sash", clothMat("#101114", { roughness: 0.5, normalScale: new T.Vector2(0.05, 0.05) }).then((m) => hem(m, 0.968, 1.062))));
      if (o.sport === "boxing" || fencing) clothes.push(both("sport", "sport-n").then(([m, n]) => add("shoes", new T.MeshStandardMaterial({ map: m, normalMap: n, roughness: 0.6, color: fencing ? "#ffffff" : "#8b8b90" }))));
      if (o.sport === "boxing" || fencing) clothes.push(wear("boots", clothMat(fencing ? "#d2d1cd" : "#1a1b1f", { roughness: fencing ? 0.9 : 0.5, normalScale: new T.Vector2(0.12, 0.12) })));
      if (o.sport === "kungfu") clothes.push(both("bare", "bare-n").then(([m, n]) => add("feet", skin(m, n, tone))));
      if (o.sport === "kungfu") clothes.push(wear("pants", clothMat("#17171a", { roughness: 0.85, normalScale: new T.Vector2(0.09, 0.09) })), wear("sash", clothMat(ink, { roughness: 0.7, normalScale: new T.Vector2(0.1, 0.1) }).then((m) => hem(m, 0.965, 1.058))));
    }
    const suf = F ? "F" : "";
    if (o.sport === "boxing") {
      // Fingers live inside the glove.
      f.body.bones.forEach((b) => { if (/Finger\d$/.test(b.name)) b.scale.setScalar(0.35); });
      add(`glove${suf}`, glossy({ color: ink, roughness: 0.38, clearcoat: 0.55, clearcoatRoughness: 0.28 }));
      add(`cuff${suf}`, new T.MeshStandardMaterial({ color: "#e9e6df", roughness: 0.6 }));
    }
    if (fencing) clothes.push(wear(`whites${suf}`, clothMat("#c9c8c4", { roughness: 0.86, normalScale: new T.Vector2(0.06, 0.06) })));
    await Promise.all(clothes);
    if (fencing) f.addFoil(ink);
    if (o.sport === "archery") { f.bow = new Bow(ink); f.group.add(f.bow.group); f.addQuiver(ink); }
    if (!quality().shadow) { f.blob = new T.Mesh(blobShape, blobInk()); f.blob.rotation.x = -Math.PI / 2; f.blob.position.y = 0.006; f.blob.renderOrder = -4; f.group.add(f.blob); }
    f.update(0.001);
    return f;
  }

  private prop(geo: T.BufferGeometry, mat: T.Material, parent: T.Object3D) {
    const m = new T.Mesh(geo, mat);
    m.castShadow = true;
    parent.add(m);
    this.disposables.push(geo, mat);
    return m;
  }

  private addFoil(ink: T.Color) {
    const b = this.body, hand = b.bones[b.id.R_Hand!]!;
    const g = new T.Group();
    g.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(b.gripAxis("R", 0), b.gripAxis("R", 1), new T.Vector3().crossVectors(b.gripAxis("R", 0), b.gripAxis("R", 1))));
    g.position.copy(b.gripAxis("R", 0)).multiplyScalar(0.085).addScaledVector(b.gripAxis("R", 1), -0.03);
    hand.add(g);
    const steel = new T.MeshStandardMaterial({ color: "#d8dde2", metalness: 1, roughness: 0.22 });
    const blade = this.prop(new T.CylinderGeometry(0.0022, 0.0055, 0.90, 6), steel, g); blade.rotation.z = -Math.PI / 2; blade.position.x = 0.51;
    const bell = this.prop(new T.SphereGeometry(0.058, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.42), steel, g); bell.rotation.z = -Math.PI / 2; bell.position.x = 0.012; steel.side = T.DoubleSide;
    this.prop(new T.SphereGeometry(0.0065, 8, 8), new T.MeshStandardMaterial({ color: ink, roughness: 0.4 }), g).position.x = 0.962;
    const grip = this.prop(new T.CylinderGeometry(0.012, 0.010, 0.13, 8), new T.MeshStandardMaterial({ color: "#1a1a1c", roughness: 0.6 }), g); grip.rotation.z = Math.PI / 2; grip.position.x = -0.04;
    // Mask: wire mesh front, white bib, trim in the corner's colour.
    const head = b.bones[b.id.Head!]!, mask = new T.Group();
    const inv = new T.Quaternion().setFromRotationMatrix(b.skeleton.boneInverses[b.id.Head!]!);
    mask.quaternion.copy(inv);
    mask.position.copy(new T.Vector3(0, b.restPos("Head").y + 0.075, b.restPos("Head").z + 0.035).applyMatrix4(b.skeleton.boneInverses[b.id.Head!]!));
    head.add(mask);
    const mesh = this.prop(new T.SphereGeometry(1, 40, 30, 0, Math.PI, Math.PI * 0.16, Math.PI * 0.70), new T.MeshStandardMaterial({ map: wireMesh(), color: "#7c8087", metalness: 0.35, roughness: 0.78, transparent: true, opacity: 0.84 }), mask);
    mesh.scale.set(0.118, 0.158, 0.140);
    const cap = this.prop(new T.SphereGeometry(1, 40, 24, Math.PI, Math.PI, 0, Math.PI * 0.62), new T.MeshStandardMaterial({ color: "#c4c3bf", roughness: 0.92, side: T.DoubleSide }), mask); cap.scale.set(0.116, 0.154, 0.128); cap.position.z = 0.004;
    const trim = this.prop(new T.TorusGeometry(1, 0.055, 10, 48), new T.MeshStandardMaterial({ color: ink, roughness: 0.5 }), mask); trim.scale.set(0.119, 0.158, 0.12); trim.position.z = 0.002;
    const bib = this.prop(new T.SphereGeometry(1, 32, 16, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.34), new T.MeshStandardMaterial({ color: "#d9d8d3", roughness: 0.8, side: T.DoubleSide }), mask); bib.scale.set(0.108, 0.17, 0.118); bib.position.set(0, -0.055, 0.004);
  }

  private addQuiver(ink: T.Color) {
    const b = this.body, i = b.id.Spine!, g = new T.Group();
    g.position.copy(new T.Vector3(-0.19, 0.93, 0.0).applyMatrix4(b.skeleton.boneInverses[i]!));
    g.quaternion.setFromRotationMatrix(b.skeleton.boneInverses[i]!);
    b.bones[i]!.add(g);
    const tilt = new T.Group(); tilt.rotation.set(-0.35, 0, -0.12); g.add(tilt);
    this.prop(new T.CylinderGeometry(0.048, 0.04, 0.42, 16, 1, true), new T.MeshStandardMaterial({ color: "#3b2416", roughness: 0.62, side: T.DoubleSide }), tilt).position.y = -0.12;
    for (let k = 0; k < 5; k++) { const a = arrow(ink); a.rotation.x = Math.PI / 2; a.position.set(Math.cos(k * 1.3) * 0.022, 0.02 + k * 0.008, Math.sin(k * 1.3) * 0.022); tilt.add(a); }
  }

  /* ── Commands ── */
  private fade(len: number) { this.from.copy(this.pose); this.fadeT = 0; this.fadeLen = len; }
  reset() { this.act = null; this.fallT = this.stumbleT = -1; this.mode = "fight"; this.fade(0.35); }
  setMode(m: Fighter["mode"], fade = 0.35) { if (this.mode === m) return; this.mode = m; this.act = null; this.fade(fade); if (m === "win") this.winClip = this.turnN % 2 ? "cheer2" : "cheer"; }
  get down() { return this.fallT >= 0; }

  attack(kind: AttackKind, impact: number, release: number) {
    if (this.down) return;
    this.mode = "fight"; this.stumbleT = -1;
    const n = this.turnN++;
    if (this.sport === "boxing" || this.sport === "kungfu") {
      const set = (this.sport === "boxing" ? BOXING : KUNGFU)[kind], move = set[n % set.length]!;
      const clip = this.body.moves.clips[move.clip]!, at = clip.impact!;
      const rate = kind === "special" ? 1.5 : 1.35;
      const start = Math.max(0, at - impact * rate);
      const len = clip.n / this.body.moves.fps;
      // How far must the body travel for the blow to land?
      const s = (name: string, t: number) => { this.body.sample(name, t, this.tmp); this.body.solve(this.tmp); };
      s(move.clip, start); const z0 = this.body.wp[0]!.z;
      s(move.clip, at);
      const reach = this.body.wp[this.body.id[move.limb === "hand" ? `${move.side}_Hand` : `${move.side}_Foot`]!]!.z - z0;
      const want = this.distance - move.gloves - (move.aim === "head" ? 0.10 : 0.13) - (move.limb === "foot" ? 0.02 : 0);
      this.act = { t: 0, impact, move, rate, start, len: (len - start) / rate, slide: clamp((want - reach * this.look.bulk) / this.look.bulk, -0.35, 0.75) };
      this.fade(Math.min(0.09, impact * 0.6));
      return;
    }
    const I = impact;
    let keys: Keys;
    if (this.sport === "fencing") {
      const G = EN_GARDE, hit = kind === "uppercut" ? LOW : kind === "kick" ? FLECHE : LUNGE;
      if (kind === "special") keys = [[0, G], [I * 0.35, LUNGE], [I * 0.6, { ...LUNGE, handR: [-0.10, 1.32, 0.80] }], [I, { ...LUNGE, handR: [0.02, 1.36, 1.20] }], [I + 0.16, LUNGE], [I + 0.6, G]];
      else if (kind === "hook") keys = [[0, G], [I * 0.5, WINDUP], [I, { ...LUNGE, handR: [0.05, 1.30, 1.08], aimR: [0.35, -0.12, 1] }], [I + 0.12, LUNGE], [I + 0.5, G]];
      else if (kind === "jab") keys = [[0, G], [I, mixTargets(G, LUNGE, 0.72)], [I + 0.08, mixTargets(G, LUNGE, 0.72)], [I + 0.36, G]];
      else keys = [[0, G], [I, hit], [I + 0.12, hit], [I + 0.5, G]];
    } else {
      const r = release, aim = kind === "uppercut" || kind === "special" ? { handL: [0, 1.56, 0.68] as Vec, aimL: [0, 0.75, 0.7] as Vec } : {};
      const d = { ...DRAWN, ...aim }, l = { ...LOOSED, ...aim };
      keys = [[0, mixTargets(NOCKED, d, 0.7)], [r * 0.8, d], [r, d], [r + 0.045, l], [r + 0.25, l], [r + 0.62, NOCKED]];
      this.bow?.fire(r);
    }
    this.act = { t: 0, impact, keys, rate: 1, start: 0, len: keys.at(-1)![0], slide: 0 };
    this.fade(Math.min(0.06, impact * 0.4));
  }

  /** The reaction of the fighter who was hit. `power` 0..1+ */
  hit(kind: AttackKind, power: number, ko: boolean, by: Fighter) {
    const m = by.act?.move?.hit ?? (kind === "uppercut" ? HIT.body! : kind === "hook" ? HIT.hook! : HIT.straight!);
    const k = 0.7 + power * 0.9;
    this.neck.p.v += m.pitch * k; this.neck.y.v += m.yaw * k; this.neck.r.v += m.roll * k;
    this.torso.p.v += m.fold * k; this.torso.y.v += m.yaw * 0.35 * k;
    this.back.v -= m.push * k * 0.75; this.dip.v -= 0.5 * k;
    if (ko) this.fall();
    else if (this.act && this.act.t < this.act.impact * 0.5 && power > 0.6) { this.act = null; this.fade(0.12); }
  }
  fall() { if (this.down) return; this.fade(0.18); this.act = null; this.stumbleT = -1; this.fallT = 0; }
  stumble(ko: boolean) { if (this.down) return; if (ko) { this.fall(); return; } this.act = null; this.stumbleT = 0; this.fade(0.08); this.torso.p.v += 5; this.neck.p.v += 4; }

  headPos(out: T.Vector3) { return out.copy(this.body.wp[this.body.id.Head!]!).add(new T.Vector3(0, 0.05, 0.09).applyQuaternion(this.body.delta("Head"))).applyMatrix4(this.group.matrixWorld); }
  chestPos(out: T.Vector3) { return out.copy(this.body.wp[this.body.id.Spine2!]!).add(new T.Vector3(0, -0.02, 0.12)).applyMatrix4(this.group.matrixWorld); }

  /* ── Every frame ── */
  update(dt: number) {
    const b = this.body, p = this.pose;
    this.clock += dt;
    this.fadeT += dt;
    [this.neck.p, this.neck.y, this.neck.r, this.torso.p, this.torso.y, this.back, this.dip].forEach((s) => s.step(dt));

    const a = this.act;
    if (a) { a.t += dt; if (a.t > a.len - 0.16) { this.act = null; this.fade(0.22); } }
    let slide = 0;
    p.q.set(b.rest.q);
    const act = this.act;
    if (this.down) this.poseFall(p, (this.fallT += dt));
    else if (act?.move) {
      b.sample(act.move.clip, act.start + act.t * act.rate, p);
      b.sample(act.move.clip, act.start, this.tmp);
      p.root.x -= this.tmp.root.x; p.root.z -= this.tmp.root.z;
      const k = act.t < act.impact ? ease(act.t / act.impact) : 1 - ease((act.t - act.impact - 0.05) / 0.32);
      slide = act.slide * k;
    } else if (act?.keys) b.pose(this.breathe(track(act.keys, act.t)), p);
    else this.base(p, dt);

    if (this.fadeT < this.fadeLen) {
      const k = ease(this.fadeT / this.fadeLen);
      this.tmp.copy(this.from).mix(p, k);
      p.copy(this.tmp);
    }
    p.root.z += slide + this.back.x;
    p.root.y += Math.min(0, this.dip.x) * 0.5;
    b.solve(p);
    this.flex(p);
    if (act?.move && this.foe) this.connect(p, act);
    if (this.sport === "fencing" || this.sport === "archery" || this.sport === "kungfu") {
      const open = act?.move?.clip === "chop" || this.mode === "win";
      b.fingers(p, "R", this.sport === "kungfu" ? (open ? 0.12 : 1) : 0.95);
      b.fingers(p, "L", this.sport === "kungfu" ? (open ? 0.12 : 1) : this.sport === "archery" ? 0.85 : 0.35);
    }
    if (this.down) { const f = b.floor(); p.root.y -= f; b.solve(p); }
    b.apply(p);
    p.root.z -= slide + this.back.x; // keep blends free of the added slide
    if (this.blob) { const h = this.body.bones[0]!.position; this.blob.position.x = h.x; this.blob.position.z = h.z; }
    this.bow?.update(dt, this);
  }

  private breathe(t: Targets): Targets {
    const s = Math.sin(this.clock * 3.1), h = Math.sin(this.clock * 6.2);
    return { ...t, hip: [t.hip[0], t.hip[1] + 0.008 * h, t.hip[2] + 0.012 * s], handR: [t.handR[0], t.handR[1] + 0.010 * s, t.handR[2] + 0.008 * h], bend: t.bend + 0.012 * s };
  }

  private base(p: Pose, dt: number) {
    const b = this.body;
    if (this.stumbleT >= 0) {
      this.stumbleT += dt;
      if (this.stumbleT > 0.62) { this.stumbleT = -1; this.fade(0.2); }
    }
    if (this.mode === "walk") return b.pose(walkPose(this.walked, this.sport), p);
    if (this.mode === "stare") return b.pose(this.breathe(this.sport === "archery" ? { ...STARE, handL: [0.30, 0.95, 0.16] } : STARE), p);
    if (this.mode === "win" || this.mode === "watch") { b.sample(this.mode === "win" ? this.winClip : "clap", this.clock, p, true); return; }
    if (this.mode === "idle") { b.sample("taunt", this.clock, p, true); return; }
    if (this.sport === "fencing" || this.sport === "archery") {
      let t = this.sport === "fencing" ? EN_GARDE : NOCKED;
      if (this.sport === "fencing") { const s = Math.sin(this.clock * 2.4); t = { ...t, hip: [0, t.hip[1], t.hip[2] + 0.05 * s], handR: [t.handR[0] + 0.02 * Math.sin(this.clock * 5), t.handR[1], t.handR[2] + 0.04 * s] }; }
      b.pose(this.breathe(t), p);
    } else {
      b.sample("guard", this.clock * (this.sport === "kungfu" ? 0.8 : 1), p, true);
      p.root.x *= 0.35; p.root.z *= 0.35;
    }
    if (this.stumbleT >= 0) p.root.z += 0.22 * Math.sin(Math.min(1, this.stumbleT / 0.62) * Math.PI);
  }

  /** Whiplash and body folding from blows, layered over whatever is playing. */
  private flex(p: Pose) {
    const b = this.body, tp = this.torso.p.x, ty = this.torso.y.x;
    const go = (n: string, ax: T.Vector3, k: number) => { if (Math.abs(k) > 1e-3) { b.twist(p, n, ax, clamp(k, -1.1, 1.1)); b.solve(p, b.id[n]!); } };
    if (Math.abs(tp) + Math.abs(ty) > 2e-3) { go("Spine1", X, tp * 0.55); go("Spine2", X, tp * 0.45); go("Spine2", Y, ty); }
    go("Neck", X, this.neck.p.x * 0.45); go("Head", X, this.neck.p.x * 0.55);
    go("Head", Y, this.neck.y.x); go("Head", Z, this.neck.r.x * 0.7);
  }

  /** Steer the striking hand onto the target around the moment of impact. */
  private connect(p: Pose, a: NonNullable<Fighter["act"]>) {
    const m = a.move!;
    if (m.limb !== "hand") return;
    const w = Math.exp(-(((a.t - a.impact) / 0.075) ** 2));
    if (w < 0.03) return;
    const b = this.body, at = m.aim === "head" ? this.foe!.headPos(new T.Vector3()) : this.foe!.chestPos(new T.Vector3());
    this.group.worldToLocal(at);
    const h = b.wp[b.id[`${m.side}_Hand`]!]!;
    const dir = at.clone().sub(b.wp[b.id[`${m.side}_UpperArm`]!]!).normalize();
    at.addScaledVector(dir, -m.gloves);
    if (m.clip.startsWith("hook")) at.x += (m.side === "L" ? 1 : -1) * 0.08;
    const elbow = b.wp[b.id[`${m.side}_Forearm`]!]!.clone();
    const shift = at.clone().sub(h).clampLength(0, 0.28);
    b.limb(p, `${m.side}_UpperArm`, `${m.side}_Forearm`, `${m.side}_Hand`, h.clone().add(shift), elbow, w * 0.9);
    b.solve(p, b.id[`${m.side}_Hand`]!);
  }

  private poseFall(p: Pose, t: number) {
    const b = this.body;
    // Legs go, the body topples like a felled tree, bounces once, then settles.
    const limp = ease(t / 0.42);
    b.pose(mixTargets({ ...STARE, hip: [0, 0.80, 0], handL: [0.28, 1.1, 0.25], handR: [-0.28, 1.1, 0.25] }, LYING, limp), p);
    let k = t < 0.62 ? (t / 0.62) ** 2.1 : 1;
    if (t >= 0.62) k -= 0.055 * Math.abs(Math.sin((t - 0.62) * 11)) * Math.exp(-(t - 0.62) * 6);
    const q = new T.Quaternion().setFromAxisAngle(X, -Math.PI * 0.5 * k);
    const w = new T.Quaternion().fromArray(p.q, 0).premultiply(q);
    w.toArray(p.q, 0);
    p.root.applyQuaternion(q);
    p.root.z -= 0.12 * k;
    p.root.y += 1; // floor() puts it down
  }

  dispose() { this.disposables.forEach((d) => d.dispose()); this.body.skeleton.dispose(); this.bow?.dispose(); }
}

let wire: T.Texture | null = null;
function wireMesh() {
  if (wire) return wire;
  const cv = document.createElement("canvas"); cv.width = cv.height = 64;
  const g = cv.getContext("2d")!;
  g.fillStyle = "#15161a"; g.fillRect(0, 0, 64, 64); g.strokeStyle = "#8d939b"; g.lineWidth = 3;
  for (let i = 0; i <= 64; i += 16) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 64); g.moveTo(0, i); g.lineTo(64, i); g.stroke(); }
  wire = new T.CanvasTexture(cv); wire.wrapS = wire.wrapT = T.RepeatWrapping; wire.repeat.set(18, 16); wire.colorSpace = T.SRGBColorSpace; wire.anisotropy = 4;
  return wire;
}

/* ── Archery gear ── */
const shaft = new T.CylinderGeometry(0.0035, 0.0035, 0.72, 6), tip = new T.CylinderGeometry(0.014, 0.017, 0.05, 12), vane = new T.PlaneGeometry(0.022, 0.07);
const dark = new T.MeshStandardMaterial({ color: "#1d1d20", roughness: 0.4 }), foam = new T.MeshStandardMaterial({ color: "#26262a", roughness: 0.95 });
/** Foam-tipped combat-archery arrow pointing along +Z. */
export function arrow(ink: T.Color): T.Group {
  const g = new T.Group(), s = new T.Mesh(shaft, dark), t = new T.Mesh(tip, foam);
  s.rotation.x = t.rotation.x = Math.PI / 2; s.position.z = 0.36; t.position.z = 0.74;
  g.add(s, t);
  const v = new T.MeshStandardMaterial({ color: ink, side: T.DoubleSide, roughness: 0.6 });
  for (let i = 0; i < 3; i++) { const h = new T.Group(), m = new T.Mesh(vane, v); m.rotation.x = Math.PI / 2; m.position.set(0.014, 0, 0.07); h.rotation.z = (i * 2 * Math.PI) / 3; h.add(m); g.add(h); }
  g.traverse((o) => { o.castShadow = true; });
  return g;
}

export class Bow {
  readonly group = new T.Group();
  private limbs: T.Mesh; private string: T.Line; private arrow: T.Group;
  private release = -1; private hidden = 0; private wob = 0;
  constructor(ink: T.Color) {
    // Recurve: riser with a grip, limbs curling forwards at the tips.
    const pts = [[0.80, 0.02], [0.74, -0.045], [0.62, -0.055], [0.42, -0.005], [0.24, 0.035], [0.10, 0.028], [0, 0.0], [-0.10, 0.028], [-0.24, 0.035], [-0.42, -0.005], [-0.62, -0.055], [-0.74, -0.045], [-0.80, 0.02]];
    const curve = new T.CatmullRomCurve3(pts.map(([y, z]) => new T.Vector3(0, y!, z!)));
    const geo = new T.TubeGeometry(curve, 72, 0.012, 10);
    const pos = geo.attributes.position!;
    for (let i = 0; i < pos.count; i++) { const y = Math.abs(pos.getY(i)), k = y < 0.2 ? 1.5 : 1; pos.setX(i, pos.getX(i) * (y > 0.2 ? 1.5 : 1.2)); const c0 = curve.getPoint(Math.round(i / 11) / 72); pos.setZ(i, c0.z + (pos.getZ(i) - c0.z) * (y > 0.2 ? 0.45 : k)); }
    geo.computeVertexNormals();
    this.limbs = new T.Mesh(geo, new T.MeshPhysicalMaterial({ color: "#5a2f17", roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.2 }));
    this.limbs.castShadow = true;
    this.string = new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3(), new T.Vector3()]), new T.LineBasicMaterial({ color: "#e8e2d0" }));
    this.string.frustumCulled = false;
    this.arrow = arrow(ink);
    this.group.add(this.limbs, this.string, this.arrow);
  }
  fire(release: number) { this.release = release; this.hidden = 0; }
  update(dt: number, f: Fighter) {
    const b = f.body, L = b.wp[b.id.L_Hand!]!.clone().addScaledVector(b.gripAxis("L", 0).applyQuaternion(b.wq[b.id.L_Hand!]!), 0.075);
    const R = b.wp[b.id.R_Hand!]!.clone().addScaledVector(b.gripAxis("R", 0).applyQuaternion(b.wq[b.id.R_Hand!]!), 0.085);
    this.hidden = Math.max(0, this.hidden - dt);
    if (this.release >= 0) { this.release -= dt; if (this.release < 0) { this.hidden = 0.42; this.wob = 1; } }
    this.wob *= Math.exp(-dt * 14);
    const held = this.hidden <= 0 && f.mode === "fight" && !f.down;
    const dir = held ? L.clone().sub(R).normalize() : new T.Vector3(0, 0.15, 1).normalize();
    if (f.mode !== "fight" || f.down) dir.set(0.25, -0.35, 1).normalize();
    const up = new T.Vector3(0, 1, 0).addScaledVector(dir, -dir.y).normalize(), x = new T.Vector3().crossVectors(up, dir);
    this.limbs.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(x, up, dir));
    this.limbs.position.copy(L);
    const at = (y: number, z: number) => L.clone().addScaledVector(up, y).addScaledVector(dir, z);
    const rest = at(0, -0.17), gap = R.clone().sub(L).length();
    const nock = held ? (gap > 0.17 ? R : rest) : rest.addScaledVector(dir, 0.02 * Math.sin(this.wob * 60) * this.wob);
    this.string.geometry.setFromPoints([at(0.79, 0.01), nock, at(-0.79, 0.01)]);
    this.arrow.visible = held;
    this.arrow.position.copy(nock);
    this.arrow.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), dir);
  }
  dispose() { this.limbs.geometry.dispose(); this.string.geometry.dispose(); }
}
