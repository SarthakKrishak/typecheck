import * as T from "three";
import type { Moves, Rig } from "./cast";

/* A posable skeleton: plays motion capture, solves limbs and blends both.
   Everything here is in the fighter's own space: metres, +Z forward, +X left. */

const V = () => new T.Vector3();
const Q = () => new T.Quaternion();
export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const ease = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const t1 = V(), t2 = V(), t3 = V(), t4 = V(), q1 = Q(), q2 = Q(), m1 = new T.Matrix4();

export type Vec = [number, number, number];
/** A pose described by where the hips, feet and hands are. Angles in radians. */
export interface Targets {
  hip: Vec; yaw: number; pitch: number;       // pelvis
  twist: number; bend: number; lean: number;  // spine, spread over its joints
  look: number; nod: number;                  // head yaw/pitch, absolute
  footL: Vec; footR: Vec; toeL: number; toeR: number; heelL: number; heelR: number;
  handL: Vec; handR: Vec; elbowL: Vec; elbowR: Vec;
  /** Direction the fingers point; omitted = straight wrist. */
  aimL?: Vec; aimR?: Vec;
}
export const mixTargets = (a: Targets, b: Targets, k: number): Targets => {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(b) as (keyof Targets)[]) {
    const x = a[key] ?? b[key], y = b[key];
    out[key] = Array.isArray(y) ? y.map((v, i) => (x as Vec)[i]! + (v - (x as Vec)[i]!) * k) : (x as number) + ((y as number) - (x as number)) * k;
  }
  return out as unknown as Targets;
};

export class Pose {
  q: Float32Array; root = V();
  constructor(n: number) { this.q = new Float32Array(n * 4); }
  copy(p: Pose) { this.q.set(p.q); this.root.copy(p.root); return this; }
  /** Blend towards `p` by k (normalised lerp, short way round). */
  mix(p: Pose, k: number) {
    if (k <= 0) return this;
    const a = this.q, b = p.q;
    for (let i = 0; i < a.length; i += 4) {
      const s = a[i]! * b[i]! + a[i + 1]! * b[i + 1]! + a[i + 2]! * b[i + 2]! + a[i + 3]! * b[i + 3]! < 0 ? -k : k;
      let l = 0;
      for (let c = 0; c < 4; c++) { a[i + c] = a[i + c]! * (1 - k) + b[i + c]! * s; l += a[i + c]! ** 2; }
      l = 1 / Math.sqrt(l);
      for (let c = 0; c < 4; c++) a[i + c]! *= l;
    }
    this.root.lerp(p.root, k);
    return this;
  }
}

export class Body {
  readonly n: number;
  readonly id: Record<string, number> = {};
  readonly bones: T.Bone[] = [];
  readonly skeleton: T.Skeleton;
  readonly rest: Pose;
  /** Current world (fighter-space) transforms. */
  readonly wq: T.Quaternion[]; readonly wp: T.Vector3[];
  private readonly rq: T.Quaternion[]; private readonly rp: T.Vector3[];
  private readonly local: T.Vector3[];
  private readonly clipBone: number[];

  readonly rig: Rig; readonly moves: Moves;
  constructor(rig: Rig, moves: Moves) {
    this.rig = rig; this.moves = moves;
    const n = (this.n = rig.bones.length);
    this.rest = new Pose(n);
    this.rest.q.set(rig.rot);
    this.local = rig.bones.map((_, i) => new T.Vector3().fromArray(rig.pos, i * 3));
    this.rest.root.copy(this.local[0]!);
    this.wq = Array.from({ length: n }, Q); this.wp = Array.from({ length: n }, V);
    rig.bones.forEach((name, i) => {
      this.id[name.replace("Bip01_", "")] = i;
      const b = new T.Bone();
      b.name = name;
      b.position.copy(this.local[i]!);
      b.quaternion.fromArray(rig.rot, i * 4);
      this.bones.push(b);
      if (rig.parent[i]! >= 0) this.bones[rig.parent[i]!]!.add(b);
    });
    this.solve(this.rest);
    this.rq = this.wq.map((q) => q.clone()); this.rp = this.wp.map((p) => p.clone());
    this.skeleton = new T.Skeleton(this.bones, this.rq.map((q, i) => new T.Matrix4().compose(this.rp[i]!, q, new T.Vector3(1, 1, 1)).invert()));
    this.clipBone = moves.bones.map((b) => rig.bones.indexOf(b));
  }

  restPos(name: string) { return this.rp[this.id[name]!]!; }

  /** Forward kinematics from bone `from` on (parents come before children). */
  solve(p: Pose, from = 0) {
    for (let i = from; i < this.n; i++) {
      const par = this.rig.parent[i]!;
      const w = this.wq[i]!.fromArray(p.q, i * 4);
      if (par < 0) { this.wp[i]!.copy(p.root); continue; }
      w.premultiply(this.wq[par]!);
      this.wp[i]!.copy(this.local[i]!).applyQuaternion(this.wq[par]!).add(this.wp[par]!);
    }
  }
  private setWorld(p: Pose, i: number, w: T.Quaternion) {
    const par = this.rig.parent[i]!;
    this.wq[i]!.copy(w);
    q2.copy(w);
    if (par >= 0) q2.premultiply(q1.copy(this.wq[par]!).invert());
    q2.toArray(p.q, i * 4);
  }
  private place(i: number) {
    const par = this.rig.parent[i]!;
    this.wp[i]!.copy(this.local[i]!).applyQuaternion(this.wq[par]!).add(this.wp[par]!);
  }

  /** Read a clip at `time` seconds. Bones the clip does not drive keep `out`'s values. */
  sample(name: string, time: number, out: Pose, loop = false) {
    const c = this.moves.clips[name]!, d = this.moves.data, stride = 3 + this.moves.bones.length * 4;
    let f = time * this.moves.fps;
    f = loop ? ((f % c.n) + c.n) % c.n : clamp(f, 0, c.n - 1);
    const a = Math.floor(f), b = loop ? (a + 1) % c.n : Math.min(a + 1, c.n - 1), k = f - a;
    let i = (c.at + a) * stride, j = (c.at + b) * stride;
    out.root.set(d[i]!, d[i + 1]!, d[i + 2]!).lerp(t1.set(d[j]!, d[j + 1]!, d[j + 2]!), k).divideScalar(8000);
    i += 3; j += 3;
    for (const bone of this.clipBone) {
      const o = bone * 4;
      const s = d[i]! * d[j]! + d[i + 1]! * d[j + 1]! + d[i + 2]! * d[j + 2]! + d[i + 3]! * d[j + 3]! < 0 ? -k : k;
      let l = 0;
      for (let q = 0; q < 4; q++) { const v = d[i + q]! * (1 - k) + d[j + q]! * s; out.q[o + q] = v; l += v * v; }
      l = 1 / Math.sqrt(l);
      for (let q = 0; q < 4; q++) out.q[o + q]! *= l;
      i += 4; j += 4;
    }
  }

  /** Turn bone `i` (and what hangs from it) by an axis-angle in fighter space. */
  twist(p: Pose, name: string, axis: T.Vector3, angle: number) {
    const i = this.id[name]!;
    this.setWorld(p, i, q1.setFromAxisAngle(axis, angle).multiply(this.wq[i]!).clone());
  }

  /** Two-bone limb: puts joint `c` at `target`, bending towards `pole`. */
  limb(p: Pose, an: string, bn: string, cn: string, target: T.Vector3, pole: T.Vector3, weight = 1) {
    const a = this.id[an]!, b = this.id[bn]!, c = this.id[cn]!;
    const A = this.wp[a]!, la = this.local[b]!.length(), lb = this.local[c]!.length();
    const goal = weight < 1 ? t4.copy(this.wp[c]!).lerp(target, weight).clone() : target;
    const dir = t1.subVectors(goal, A);
    const d = clamp(dir.length(), Math.abs(la - lb) + 0.02, (la + lb) * 0.998);
    dir.normalize();
    const side = t2.subVectors(pole, A); side.addScaledVector(dir, -side.dot(dir));
    if (side.lengthSq() < 1e-6) side.set(0, 0, 1).addScaledVector(dir, -dir.z);
    side.normalize();
    const x = (la * la - lb * lb + d * d) / (2 * d), y = Math.sqrt(Math.max(0, la * la - x * x));
    const joint = t3.copy(A).addScaledVector(dir, x).addScaledVector(side, y).clone();
    const end = A.clone().addScaledVector(dir, d);
    const nrm = new T.Vector3().crossVectors(dir, side).negate().normalize();
    const ra = this.rp[a]!, rb = this.rp[b]!, rc = this.rp[c]!;
    const u = new T.Vector3().subVectors(rb, ra).normalize(), v = new T.Vector3().subVectors(rc, rb).normalize();
    const rn = new T.Vector3().crossVectors(u, v).normalize();
    const nn = new T.Vector3().crossVectors(t1.subVectors(joint, A), t2.subVectors(end, joint)).normalize();
    if (nn.lengthSq() < 0.5) nn.copy(nrm);
    this.setWorld(p, a, turn(u, rn, t1.subVectors(joint, A).normalize(), nn).multiply(this.rq[a]!));
    this.place(b);
    this.setWorld(p, b, turn(v, rn, t1.subVectors(end, this.wp[b]!).normalize(), nn).multiply(this.rq[b]!));
    this.place(c);
  }

  /** Build a full pose from hip/hand/foot targets. */
  pose(t: Targets, out: Pose) {
    out.q.set(this.rest.q);
    const Y = new T.Vector3(0, 1, 0), X = new T.Vector3(1, 0, 0);
    const D = Q().setFromAxisAngle(Y, t.yaw).multiply(Q().setFromAxisAngle(X, t.pitch));
    out.root.fromArray(t.hip);
    this.wp[0]!.copy(out.root);
    const set = (name: string, d: T.Quaternion) => { const i = this.id[name]!; if (i > 0) this.place(i); this.setWorld(out, i, d.clone().multiply(this.rq[i]!)); };
    set("Bip01", D);
    if (this.id.Pelvis != null) set("Pelvis", D);
    ["Spine", "Spine1", "Spine2"].forEach((s, i) => {
      const k = i / 2; // the thighs hang from the first spine joint, so it stays with the hips
      set(s, Q().setFromAxisAngle(Y, t.yaw + t.twist * k).multiply(Q().setFromAxisAngle(X, t.pitch + t.bend * k)).multiply(Q().setFromAxisAngle(new T.Vector3(0, 0, 1), t.lean * k)));
    });
    const top = this.wq[this.id.Spine2!]!.clone().multiply(this.rq[this.id.Spine2!]!.clone().invert());
    const head = Q().setFromAxisAngle(Y, t.look).multiply(Q().setFromAxisAngle(X, t.nod));
    set("Neck", top.clone().slerp(head, 0.5));
    set("Head", head);
    for (const s of ["L", "R"] as const) {
      set(`${s}_Clavicle`, top);
      this.place(this.id[`${s}_UpperArm`]!);
      const hand = t1.fromArray(t[`hand${s}`]).clone(), elbow = t2.fromArray(t[`elbow${s}`]).clone();
      this.limb(out, `${s}_UpperArm`, `${s}_Forearm`, `${s}_Hand`, hand, elbow);
      const fore = this.delta(`${s}_Forearm`), aim = t[`aim${s}`];
      if (aim) {
        const x = this.gripAxis(s, 0).applyQuaternion(this.rq[this.id[`${s}_Hand`]!]!).applyQuaternion(fore);
        fore.premultiply(Q().setFromUnitVectors(x.normalize(), t1.fromArray(aim).normalize()));
      }
      set(`${s}_Hand`, fore);
      this.place(this.id[`${s}_Thigh`]!);
      const foot = t1.fromArray(t[`foot${s}`]).clone(), toe = t[`toe${s}`], heel = t[`heel${s}`];
      foot.y += this.restPos(`${s}_Foot`).y;
      // Lifting the heel pivots the foot about its ball.
      const ball = 0.13;
      foot.y += Math.sin(heel) * ball; foot.x += Math.sin(toe) * ball * (1 - Math.cos(heel)); foot.z += Math.cos(toe) * ball * (1 - Math.cos(heel));
      const hipAt = this.wp[this.id[`${s}_Thigh`]!]!;
      const knee = hipAt.clone().lerp(foot, 0.5).add(t3.set(Math.sin(toe) + Math.sin(t.yaw) * 0.35, 0.1, Math.cos(toe) + Math.cos(t.yaw) * 0.35).normalize());
      this.limb(out, `${s}_Thigh`, `${s}_Calf`, `${s}_Foot`, foot, knee);
      set(`${s}_Foot`, Q().setFromAxisAngle(Y, toe).multiply(Q().setFromAxisAngle(X, heel)));
    }
  }

  delta(name: string) { const i = this.id[name]!; return this.wq[i]!.clone().multiply(this.rq[i]!.clone().invert()); }
  /** Hand axes in hand space: 0 fingers, 1 back of the hand, 2 thumb side. */
  gripAxis(s: "L" | "R", axis: 0 | 1 | 2) { return new T.Vector3().fromArray(this.rig.grip[s][axis]); }

  /** Curl the fingers: 0 open, 1 fist. */
  fingers(p: Pose, s: "L" | "R", curl: number) {
    const hand = this.wq[this.id[`${s}_Hand`]!]!;
    const thumbSide = this.gripAxis(s, 2).applyQuaternion(hand), along = this.gripAxis(s, 0).applyQuaternion(hand), back = this.gripAxis(s, 1).applyQuaternion(hand);
    const sign = new T.Vector3().crossVectors(thumbSide, along).dot(back) > 0 ? -1 : 1;
    for (let i = this.id[`${s}_Hand`]! + 1; i < this.n; i++) {
      const m = new RegExp(`^Bip01_${s}_Finger(\\d)(\\d?)$`).exec(this.rig.bones[i]!);
      if (!m) continue;
      const thumb = m[1] === "0";
      const par = this.rig.parent[i]!;
      const base = this.wq[par]!.clone().multiply(q1.fromArray(this.rest.q, i * 4));
      const axis = thumb ? back.clone().multiplyScalar(0.4).addScaledVector(thumbSide, 0.9).normalize() : thumbSide;
      this.setWorld(p, i, Q().setFromAxisAngle(axis, sign * curl * (thumb ? 0.55 : m[2] ? 1.45 : 1.25)).multiply(base));
      this.place(i);
    }
  }

  /** Lowest point of the body, allowing for flesh around the joints. */
  floor(): number {
    let y = Infinity;
    for (const [n, r] of FLESH) y = Math.min(y, this.wp[this.id[n]!]!.y - r);
    return y;
  }

  /** Copy the pose onto the bones that three.js draws. */
  apply(p: Pose) {
    this.bones.forEach((b, i) => b.quaternion.fromArray(p.q, i * 4));
    this.bones[0]!.position.copy(p.root);
  }
}
const FLESH: [string, number][] = [["Head", 0.09], ["Spine2", 0.12], ["Pelvis", 0.11], ["L_UpperArm", 0.06], ["R_UpperArm", 0.06], ["L_Forearm", 0.045], ["R_Forearm", 0.045], ["L_Hand", 0.05], ["R_Hand", 0.05], ["L_Calf", 0.06], ["R_Calf", 0.06], ["L_Foot", 0.08], ["R_Foot", 0.08], ["L_Toe0", 0.02], ["R_Toe0", 0.02]];

/** Rotation taking the frame (a, an) onto (b, bn). */
function turn(a: T.Vector3, an: T.Vector3, b: T.Vector3, bn: T.Vector3) {
  const f = Q().setFromRotationMatrix(m1.makeBasis(a, an, new T.Vector3().crossVectors(a, an)));
  const g = Q().setFromRotationMatrix(m1.makeBasis(b, bn, new T.Vector3().crossVectors(b, bn)));
  return g.multiply(f.invert());
}
