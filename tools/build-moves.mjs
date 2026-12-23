// CMU motion capture + Rocketbox clips -> public/fighters/moves-{m,f}.{json,pack}
//   node tools/build-moves.mjs <assets folder>
// Each clip is stored at 60 fps: root position + one local quaternion per bone.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import * as T from "three";
import { readFbx } from "./fbx-node.mjs";
import { loadMocap } from "./mocap.mjs";

const SRC = process.argv[2];
const FPS = 60;
const UP = new T.Vector3(0, 1, 0);

// target bone -> [mocap bone, joint whose direction defines the limb (target, source)]
const MAP = {
  Bip01: ["Hips"], Bip01_Spine: ["LowerBack"], Bip01_Spine1: ["Spine"], Bip01_Spine2: ["Spine1"], Bip01_Neck: ["Neck1"], Bip01_Head: ["Head"],
};
for (const [s, S] of [["L", "Left"], ["R", "Right"]]) Object.assign(MAP, {
  [`Bip01_${s}_Clavicle`]: [`${S}Shoulder`],
  [`Bip01_${s}_UpperArm`]: [`${S}Arm`, `Bip01_${s}_Forearm`, `${S}ForeArm`],
  [`Bip01_${s}_Forearm`]: [`${S}ForeArm`, `Bip01_${s}_Hand`, `${S}Hand`],
  [`Bip01_${s}_Hand`]: [`${S}Hand`, null, `Bip01_${s}_Forearm`],
  [`Bip01_${s}_Thigh`]: [`${S}UpLeg`, `Bip01_${s}_Calf`, `${S}Leg`],
  [`Bip01_${s}_Calf`]: [`${S}Leg`, `Bip01_${s}_Foot`, `${S}Foot`],
  [`Bip01_${s}_Foot`]: [`${S}Foot`, `Bip01_${s}_Toe0`, `${S}ToeBase`],
});
export const BONES = ["Bip01", "Bip01_Pelvis", ...Object.keys(MAP).slice(1)];

/** `t`: moment of impact in the source. `by`: striking joint (sets the facing). */
export const CLIPS = {
  // boxing
  guard:    { src: "14_01", loop: [8.9, 11.1], by: "RightHand", face: 11.30 },
  jab:      { src: "14_02", t: 2.20, pre: 0.32, post: 0.42, by: "LeftHand" },
  jab2:     { src: "14_01", t: 32.62, pre: 0.30, post: 0.30, by: "LeftHand" },
  cross:    { src: "14_02", t: 16.85, pre: 0.32, post: 0.5, by: "RightHand" },
  cross2:   { src: "14_01", t: 27.68, pre: 0.36, post: 0.5, by: "RightHand" },
  hook:     { src: "14_01", t: 19.80, pre: 0.36, post: 0.45, by: "LeftHand" },
  hook2:    { src: "14_01", t: 37.38, pre: 0.40, post: 0.5, by: "RightHand" },
  uppercut: { src: "14_03", t: 20.73, pre: 0.42, post: 0.5, by: "RightHand" },
  uppercut2:{ src: "14_03", t: 25.32, pre: 0.42, post: 0.5, by: "RightHand" },
  body:     { src: "14_03", t: 27.02, pre: 0.32, post: 0.5, by: "RightHand" },
  combo:    { src: "14_01", t: 44.68, pre: 0.72, post: 0.5, by: "RightHand" },
  // karate
  front:    { src: "135_04", t: 4.85, pre: 0.5, post: 0.6, by: "LeftFoot" },
  round:    { src: "135_07", t: 0.98, pre: 0.5, post: 0.6, by: "RightFoot" },
  roundL:   { src: "135_07", t: 3.68, pre: 0.5, post: 0.6, by: "LeftFoot" },
  side:     { src: "135_11", t: 5.08, pre: 0.5, post: 0.6, by: "RightFoot" },
  jumpkick: { src: "75_16", t: 2.07, pre: 0.5, post: 0.5, by: "RightFoot" },
  punch:    { src: "135_09", t: 6.33, pre: 0.4, post: 0.4, by: "RightHand" },
  punchL:   { src: "135_09", t: 4.40, pre: 0.4, post: 0.4, by: "LeftHand" },
  chop:     { src: "135_06", t: 13.17, pre: 0.4, post: 0.4, by: "RightHand" },
  // sword
  thrust:   { src: "02_08", t: 6.98, pre: 0.45, post: 0.6, by: "RightHand" },
  thrust2:  { src: "02_08", t: 2.00, pre: 0.45, post: 0.6, by: "RightHand" },
  slash:    { src: "02_08", t: 9.63, pre: 0.45, post: 0.6, by: "RightHand" },
  // Rocketbox (same skeleton, copied as is)
  cheer:    { fbx: "m_cheer_01", from: 1, to: 6 },
  cheer2:   { fbx: "m_cheer_03", from: 0.3, to: 5 },
  clap:     { fbx: "m_claphands_01", from: 1, to: 4 },
  taunt:    { fbx: "m_idle_angry_01", from: 0.5, to: 7 },
};

export function skeletonOf(name) {
  const root = readFbx(join(SRC, "rocketbox", name, `${name}.fbx`));
  root.updateMatrixWorld(true);
  const rig = {};
  root.traverse((o) => {
    if (!o.isBone || rig[o.name]) return;
    const pos = new T.Vector3(), quat = new T.Quaternion();
    o.matrixWorld.decompose(pos, quat, new T.Vector3());
    rig[o.name] = { pos: pos.multiplyScalar(0.01), quat, parent: o.parent?.isBone ? o.parent.name : null };
  });
  return rig;
}

const parentOf = (rig, b) => { let p = rig[b].parent; while (p && !BONES.includes(p)) p = rig[p].parent; return p; };
const dir = (a, b) => new T.Vector3().subVectors(b, a).normalize();

/** World rotations + root -> local quaternions, with the feet put on the floor. */
function finish(rig, frames, ground = true) {
  const offset = {};
  for (const b of BONES) { const p = parentOf(rig, b); offset[b] = p ? rig[b].pos.clone().sub(rig[p].pos).applyQuaternion(rig[p].quat.clone().invert()) : null; }
  const low = [];
  for (const f of frames) {
    f.local = {};
    const at = { Bip01: f.root };
    for (const b of BONES) {
      const p = parentOf(rig, b);
      f.local[b] = p ? f.world[p].clone().invert().multiply(f.world[b]) : f.world[b].clone();
      if (p) at[b] = offset[b].clone().applyQuaternion(f.world[p]).add(at[p]);
    }
    f.at = at;
    low.push(Math.min(...["L", "R"].map((s) => {
      const foot = `Bip01_${s}_Foot`, toe = `Bip01_${s}_Toe0`;
      const t = rig[toe].pos.clone().sub(rig[foot].pos).applyQuaternion(rig[foot].quat.clone().invert()).applyQuaternion(f.world[foot]).add(at[foot]);
      return Math.min(at[foot].y - rig[foot].pos.y, t.y - rig[toe].pos.y);
    })));
  }
  if (ground) {
    const floor = [...low].sort((a, b) => a - b)[Math.floor(low.length * 0.1)];
    frames.forEach((f, i) => { f.root.y -= floor; if (low[i] < floor) f.root.y += floor - low[i]; });
  }
  return frames;
}

const mocaps = new Map();
const mocap = (n) => { if (!mocaps.has(n)) mocaps.set(n, loadMocap(join(SRC, "mocap", `${n}.bvh`))); return mocaps.get(n); };

function fromMocap(rig, c) {
  const m = mocap(c.src);
  const legS = m.rest.get("LeftUpLeg").distanceTo(m.rest.get("LeftLeg")) + m.rest.get("LeftLeg").distanceTo(m.rest.get("LeftFoot"));
  const legT = rig.Bip01_L_Thigh.pos.distanceTo(rig.Bip01_L_Calf.pos) + rig.Bip01_L_Calf.pos.distanceTo(rig.Bip01_L_Foot.pos);
  const scale = legT / legS;
  // Rotation that puts each target limb into the mocap's rest pose.
  const align = {};
  for (const [b, [, tj, sj]] of Object.entries(MAP)) {
    align[b] = tj ? new T.Quaternion().setFromUnitVectors(dir(rig[b].pos, rig[tj].pos), dir(m.rest.get(MAP[b][0]), m.rest.get(sj))) : new T.Quaternion();
  }
  for (const s of ["L", "R"]) align[`Bip01_${s}_Hand`] = align[`Bip01_${s}_Forearm`];
  // Turn the clip so the blow travels along +Z.
  m.pose(c.t ?? c.face);
  const d = m.p(c.by).sub(m.p("Hips")).setY(0).normalize();
  const turn = new T.Quaternion().setFromAxisAngle(UP, -Math.atan2(d.x, d.z));
  const [from, to] = c.loop ?? [c.t - c.pre, c.t + c.post];
  m.pose(from);
  const origin = m.p("LeftFoot").add(m.p("RightFoot")).multiplyScalar(0.5).setY(0);
  const frames = [];
  for (let i = 0, n = Math.round((to - from) * FPS); i <= n; i++) {
    m.pose(from + i / FPS);
    const world = {};
    for (const b of Object.keys(MAP)) world[b] = turn.clone().multiply(m.q(MAP[b][0])).multiply(align[b]).multiply(rig[b].quat);
    world.Bip01_Pelvis = world.Bip01.clone().multiply(rig.Bip01.quat.clone().invert()).multiply(rig.Bip01_Pelvis.quat);
    frames.push({ world, root: m.p("Hips").sub(origin).applyQuaternion(turn).multiplyScalar(scale) });
  }
  return finish(rig, frames);
}

function fromFbx(rig, c) {
  const root = readFbx(join(SRC, "rocketbox", `${c.fbx}.max.fbx`));
  const mixer = new T.AnimationMixer(root);
  mixer.clipAction(root.animations[0]).play();
  const by = {};
  root.traverse((o) => { if (BONES.includes(o.name)) by[o.name] ??= o; });
  const frames = [];
  for (let t = c.from; t <= c.to; t += 1 / FPS) {
    mixer.setTime(t);
    root.updateMatrixWorld(true);
    const world = {};
    for (const b of BONES) world[b] = by[b].getWorldQuaternion(new T.Quaternion());
    frames.push({ world, root: by.Bip01.getWorldPosition(new T.Vector3()).multiplyScalar(0.01) });
  }
  const o = frames[0].root.clone().setY(0);
  frames.forEach((f) => f.root.sub(o));
  return finish(rig, frames);
}

/** Make the last part of a clip run into its first frame. */
function closeLoop(frames, blend) {
  const n = frames.length, out = frames.slice(0, n - blend);
  for (let i = 0; i < blend; i++) {
    const k = i / blend, a = frames[n - blend + i], b = out[i];
    const e = k * k * (3 - 2 * k);
    b.root = a.root.clone().lerp(b.root, e);
    for (const q of BONES) b.local[q] = a.local[q].clone().slerp(b.local[q], e);
  }
  return out;
}

export function write(id, rig, clips) {
  const head = { fps: FPS, bones: BONES, clips: {} };
  const data = [];
  let at = 0;
  for (const [name, { frames, impact }] of Object.entries(clips)) {
    head.clips[name] = { at, n: frames.length, ...(impact != null ? { impact: +impact.toFixed(3) } : {}) };
    const prev = {};
    for (const f of frames) {
      data.push(...f.root.toArray().map((v) => Math.round(v * 8000)));
      for (const b of BONES) {
        const q = f.local[b].normalize();
        if (prev[b] && prev[b].dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        prev[b] = q;
        data.push(...q.toArray().map((v) => Math.round(v * 32767)));
      }
    }
    at += frames.length;
  }
  mkdirSync("public/fighters", { recursive: true });
  writeFileSync(`public/fighters/moves-${id}.json`, JSON.stringify(head));
  writeFileSync(`public/fighters/moves-${id}.pack`, gzipSync(Buffer.from(new Int16Array(data).buffer), { level: 9 }));
  console.log(id, Object.keys(clips).length, "clips", (data.length * 2 / 1024 | 0) + " KB");
}

for (const [id, name] of [["m", "Sports_Male_01"], ["f", "Sports_Female_02"]]) {
  const rig = skeletonOf(name);
  const clips = {};
  for (const [n, c] of Object.entries(CLIPS)) {
    let frames = c.src ? fromMocap(rig, c) : fromFbx(rig, c);
    if (c.loop) frames = closeLoop(frames, 24);
    else if (c.fbx) frames = closeLoop(frames, 30);
    clips[n] = { frames, impact: c.t != null ? c.pre : undefined };
  }
  write(id, rig, clips);
}
