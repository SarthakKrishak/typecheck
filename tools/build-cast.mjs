// Microsoft Rocketbox athletes -> public/fighters/cast.{json,bin} + WebP textures.
//   node tools/build-cast.mjs <assets folder>
// Bodies are recombined into fighters: bare torso + cloth shorts, four faces on
// one head, plus generated kit (gloves, trousers, fencing whites).
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import sharp from "sharp";
import * as T from "three";
import { readFbx } from "./fbx-node.mjs";

const SRC = process.argv[2];
const OUT = "public/fighters";
mkdirSync(OUT, { recursive: true });
const KEEP = /^Bip01(_(Pelvis|Spine\d?|Neck|Head|[LR]_(Clavicle|UpperArm|Forearm|Hand|Thigh|Calf|Foot|Toe0|Finger\d+)))?$/;

/* ── Loading ── */
function load(name) {
  const root = readFbx(join(SRC, "rocketbox", name, `${name}.fbx`));
  root.updateMatrixWorld(true);
  let mesh;
  root.traverse((o) => { if (o.isSkinnedMesh) mesh = o; });
  const bones = [];
  root.traverse((o) => { if (o.isBone && KEEP.test(o.name) && !bones.some((b) => b.name === o.name)) bones.push(o); });
  const index = new Map(bones.map((b, i) => [b.name, i]));
  const up = (b) => { while (b && !index.has(b.name)) b = b.parent; return b ? index.get(b.name) : -1; };
  const rest = bones.map((b) => {
    const p = new T.Vector3(), q = new T.Quaternion();
    b.matrixWorld.decompose(p, q, new T.Vector3());
    return new T.Matrix4().compose(p.multiplyScalar(0.01), q, new T.Vector3(1, 1, 1));
  });
  const parent = bones.map((b) => up(b.parent));
  const remap = mesh.skeleton.bones.map((b) => Math.max(0, up(b)));
  const g = mesh.geometry, at = g.attributes, nm = new T.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const parts = {};
  for (const grp of g.groups) {
    const mat = [].concat(mesh.material)[grp.materialIndex].name;
    const part = /head/.test(mat) ? "head" : /opacity/.test(mat) ? "hair" : "body";
    const tris = (parts[part] ??= []);
    for (let i = grp.start; i < grp.start + grp.count; i += 3) tris.push([0, 1, 2].map((k) => {
      const v = i + k, sum = new Map();
      for (let c = 0; c < 4; c++) { const w = at.skinWeight.getComponent(v, c); if (w > 0) { const j = remap[at.skinIndex.getComponent(v, c)]; sum.set(j, (sum.get(j) ?? 0) + w); } }
      return {
        p: new T.Vector3().fromBufferAttribute(at.position, v).applyMatrix4(mesh.matrixWorld).multiplyScalar(0.01),
        n: new T.Vector3().fromBufferAttribute(at.normal, v).applyMatrix3(nm).normalize(),
        u: at.uv.getX(v), v: at.uv.getY(v), w: [...sum].sort((a, b) => b[1] - a[1]).slice(0, 4),
      };
    }));
  }
  return { name, names: bones.map((b) => b.name), index, rest, parent, parts, pos: (n) => new T.Vector3().setFromMatrixPosition(rest[index.get(n)]) };
}

/* ── Textures ── */
function tga(file, size) {
  const b = readFileSync(file);
  const w = b.readUInt16LE(12), h = b.readUInt16LE(14), n = b[16] / 8, top = b[17] & 0x20;
  const px = Buffer.from(b.subarray(18 + b[0], 18 + b[0] + w * h * n));
  for (let i = 0; i < px.length; i += n) { const t = px[i]; px[i] = px[i + 2]; px[i + 2] = t; }
  const img = sharp(px, { raw: { width: w, height: h, channels: n } });
  // Two passes: sharp would otherwise resize before flipping back.
  return (top ? img : img.flip()).png({ compressionLevel: 0 }).toBuffer().then((x) => (size ? sharp(x).resize(size) : sharp(x)));
}
const tex = (dir, id, size) => tga(join(SRC, "rocketbox", dir, `${id}.tga`), size);
const raw = async (img) => (await img.removeAlpha().raw().toBuffer({ resolveWithObject: true })).data;
const save = (img, name, quality = 82) => img.webp({ quality, smartSubsample: true }).toFile(`${OUT}/${name}.webp`);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const HS = 2048;
const mean = (px, size, x0, x1, y0, y1) => {
  const s = [0, 0, 0]; let n = 0;
  for (let y = y0 * size | 0; y < y1 * size; y += 2) for (let x = x0 * size | 0; x < x1 * size; x += 2) { const o = (y * size + x) * 3; if (px[o] + px[o + 1] + px[o + 2] < 90) continue; for (let c = 0; c < 3; c++) s[c] += px[o + c]; n++; }
  return s.map((v) => v / n);
};
const TONES = {};
async function faces() {
  const list = [["Sports_Male_01", "m021"], ["Sports_Male_02", "m301"], ["Sports_Male_03", "m300"], ["Sports_Male_04", "m026"]];
  const [baseC, baseN] = await Promise.all([raw(await tex("Sports_Male_01", "m021_head_color", HS)), raw(await tex("Sports_Male_01", "m021_head_normal", 1024))]);
  const tone0 = mean(baseC, HS, 0.3, 0.7, 0.575, 0.6);
  await Promise.all(list.map(async ([dir, id], i) => {
    const [c, n] = await Promise.all([raw(await tex(dir, `${id}_head_color`, HS)), raw(await tex(dir, `${id}_head_normal`, 1024))]);
    const tone = mean(c, HS, 0.3, 0.7, 0.575, 0.6);
    const k = tone.map((v, j) => v / tone0[j]);
    TONES[i + 1] = k.map((v) => +v.toFixed(3));
    const mix = (dst, base, size, gain) => {
      if (i === 0) return dst;
      for (let y = Math.floor(0.535 * size); y < size; y++) for (let x = 0; x < size; x++) {
        if (y > 0.6 * size && x < 0.32 * size && y > 0.605 * size) { if (y > 0.62 * size && x < 0.3 * size) continue; } // mouth + eye island
        const w = smooth(0.54, 0.585, y / size), o = (y * size + x) * 3;
        for (let j = 0; j < 3; j++) dst[o + j] = Math.min(255, dst[o + j] * (1 - w) + base[o + j] * gain[j] * w);
      }
      return dst;
    };
    await save(sharp(mix(c, baseC, HS, k), { raw: { width: HS, height: HS, channels: 3 } }), `head${i + 1}`, 80);
    await save(sharp(mix(n, baseN, 1024, [1, 1, 1]), { raw: { width: 1024, height: 1024, channels: 3 } }), `head${i + 1}-n`, 84);
  }));
}

/** Tiling cloth: long soft folds over a fine weave, as a normal map. */
async function cloth() {
  const N = 512, h = new Float32Array(N * N);
  let s = 7; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const waves = Array.from({ length: 26 }, () => { const fx = Math.round(1 + rnd() * 7), fy = Math.round(-4 + rnd() * 8); return { fx, fy, a: 1 / Math.hypot(fx, fy) ** 1.1, p: rnd() * 6.28, b: rnd() * 6.28 }; });
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const X = (x / N) * 2 * Math.PI, Y = (y / N) * 2 * Math.PI; let v = 0;
    for (const w of waves) v += w.a * (1 - Math.abs(Math.sin(0.5 * (w.fx * 2 * X + w.fy * 2 * Y + w.p) + 0.7 * Math.sin(Y + w.b)))) ** 2;
    h[y * N + x] = v * 5 + 0.10 * (Math.sin(X * 128) * Math.sin(Y * 128));
  }
  const px = Buffer.alloc(N * N * 3);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = h[y * N + ((x + 1) % N)] - h[y * N + ((x + N - 1) % N)], dy = h[((y + 1) % N) * N + x] - h[((y + N - 1) % N) * N + x];
    const n = new T.Vector3(-dx * 2.2, dy * 2.2, 1).normalize(), o = (y * N + x) * 3;
    px[o] = (n.x * 0.5 + 0.5) * 255; px[o + 1] = (n.y * 0.5 + 0.5) * 255; px[o + 2] = (n.z * 0.5 + 0.5) * 255;
  }
  await save(sharp(px, { raw: { width: N, height: N, channels: 3 } }), "cloth-n", 88);
}

/* ── Geometry tools ── */
const key = (p) => `${Math.round(p.x * 2e3)},${Math.round(p.y * 2e3)},${Math.round(p.z * 2e3)}`;
/** Average normals of vertices that share a position, so an inflated shell never cracks. */
function smoothNormals(tris) {
  const sum = new Map();
  for (const t of tris) for (const v of t) sum.set(key(v.p), (sum.get(key(v.p)) ?? new T.Vector3()).add(v.n));
  sum.forEach((n) => n.normalize());
  return (v) => sum.get(key(v.p));
}
/** A garment: the body pushed outwards by `thick(p)` (metres); null = no cloth there. */
function garment(tris, inside, thick, repeat = 2.2) {
  const src = tris.filter((t) => t.every((v) => inside(v.p, v)));
  const n = smoothNormals(tris);
  const out = src.map((t) => {
    const fn = new T.Vector3().subVectors(t[1].p, t[0].p).cross(new T.Vector3().subVectors(t[2].p, t[0].p));
    const side = Math.abs(fn.x) > Math.abs(fn.z);
    return t.map((v) => ({ p: v.p.clone().addScaledVector(n(v), thick(v.p)), n: n(v).clone(), u: (side ? v.p.z : v.p.x) * repeat, v: v.p.y * repeat, w: v.w }));
  });
  return recompute(out);
}
function recompute(tris) {
  const sum = new Map();
  for (const t of tris) {
    const f = new T.Vector3().subVectors(t[1].p, t[0].p).cross(new T.Vector3().subVectors(t[2].p, t[0].p));
    for (const v of t) sum.set(key(v.p), (sum.get(key(v.p)) ?? new T.Vector3()).add(f));
  }
  for (const t of tris) for (const v of t) v.n = sum.get(key(v.p)).clone().normalize();
  return tris;
}
const folds = (p) => 0.004 * Math.sin(p.y * 34 + p.x * 21) * Math.sin(p.x * 47 + p.z * 39 + p.y * 9);

/** Surface nets over a signed distance function (metres). */
function surface(sdf, lo, hi, step) {
  const n = [0, 1, 2].map((i) => Math.ceil((hi[i] - lo[i]) / step) + 1);
  const id = (x, y, z) => x + n[0] * (y + n[1] * z), f = new Float32Array(n[0] * n[1] * n[2]);
  const P = (x, y, z) => new T.Vector3(lo[0] + x * step, lo[1] + y * step, lo[2] + z * step);
  for (let z = 0; z < n[2]; z++) for (let y = 0; y < n[1]; y++) for (let x = 0; x < n[0]; x++) f[id(x, y, z)] = sdf(P(x, y, z));
  const cell = new Map(), tris = [], e = 1e-3;
  const grad = (p) => new T.Vector3(sdf(p.clone().setX(p.x + e)) - sdf(p.clone().setX(p.x - e)), sdf(p.clone().setY(p.y + e)) - sdf(p.clone().setY(p.y - e)), sdf(p.clone().setZ(p.z + e)) - sdf(p.clone().setZ(p.z - e))).normalize();
  for (let z = 0; z < n[2] - 1; z++) for (let y = 0; y < n[1] - 1; y++) for (let x = 0; x < n[0] - 1; x++) {
    let any = 0; const sum = new T.Vector3();
    const c = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [x + (k & 1), y + ((k >> 1) & 1), z + (k >> 2)]);
    for (const [a, b] of [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]) {
      const fa = f[id(...c[a])], fb = f[id(...c[b])];
      if (fa < 0 !== fb < 0) { sum.add(P(...c[a]).lerp(P(...c[b]), fa / (fa - fb))); any++; }
    }
    if (any) { const p = sum.divideScalar(any); cell.set(id(x, y, z), { p, n: grad(p) }); }
  }
  for (let z = 1; z < n[2] - 1; z++) for (let y = 1; y < n[1] - 1; y++) for (let x = 1; x < n[0] - 1; x++) {
    const a = f[id(x, y, z)] < 0;
    [[id(x + 1, y, z), [[0, 0, 0], [0, -1, 0], [0, -1, -1], [0, 0, -1]]], [id(x, y + 1, z), [[0, 0, 0], [0, 0, -1], [-1, 0, -1], [-1, 0, 0]]], [id(x, y, z + 1), [[0, 0, 0], [-1, 0, 0], [-1, -1, 0], [0, -1, 0]]]].forEach(([other, q]) => {
      if (a === f[other] < 0) return;
      const v = q.map(([i, j, k]) => cell.get(id(x + i, y + j, z + k)));
      if (v.some((c) => !c)) return;
      const o = a ? [0, 1, 2, 3] : [3, 2, 1, 0];
      tris.push([v[o[0]], v[o[1]], v[o[2]]], [v[o[0]], v[o[2]], v[o[3]]]);
    });
  }
  return tris;
}
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
const ell = (p, c, r) => { const q = new T.Vector3((p.x - c[0]) / r[0], (p.y - c[1]) / r[1], (p.z - c[2]) / r[2]); const k0 = q.length(), k1 = Math.hypot(q.x / r[0], q.y / r[1], q.z / r[2]); return k1 ? (k0 * (k0 - 1)) / k1 : -Math.min(...r); };
const caps = (p, a, b, ra, rb) => { const A = new T.Vector3(...a), d = new T.Vector3(...b).sub(A), t = Math.min(1, Math.max(0, p.clone().sub(A).dot(d) / d.lengthSq())); return p.distanceTo(A.addScaledVector(d, t)) - (ra + (rb - ra) * t); };

/* x: towards the knuckles, y: back of the hand, z: thumb side */
const gloveShape = (p) => {
  let d = ell(p, [0.082, 0.012, -0.002], [0.078, 0.056, 0.060]);
  d = smin(d, ell(p, [0.066, -0.026, -0.002], [0.056, 0.040, 0.053]), 0.03);
  d = smin(d, caps(p, [0.0, 0, 0], [0.05, 0.004, 0], 0.041, 0.05), 0.03);
  const thumb = caps(p, [0.028, -0.012, 0.048], [0.098, -0.030, 0.054], 0.022, 0.021);
  return smin(d, thumb, 0.010);
};
const cuffShape = (p) => { const r = Math.hypot(p.y, p.z), R = 0.043 + Math.max(0, -p.x - 0.02) * 0.10; const wall = Math.abs(r - R + 0.004) - 0.0075; return Math.max(wall, p.x - 0.012, -0.095 - p.x); };

function handFrame(rig, s) {
  const h = rig.pos(`Bip01_${s}_Hand`);
  const x = rig.pos(`Bip01_${s}_Finger2`).sub(h).normalize();
  const z = rig.pos(`Bip01_${s}_Finger1`).sub(rig.pos(`Bip01_${s}_Finger4`)); z.addScaledVector(x, -z.dot(x)).normalize();
  const y = new T.Vector3().crossVectors(z, x).multiplyScalar(s === "L" ? 1 : 1);
  // y must point out of the back of the hand: away from the curl of the fingers.
  const tip = rig.pos(`Bip01_${s}_Finger2`), end = rig.pos(`Bip01_${s}_Finger22`).sub(tip);
  if (end.addScaledVector(x, -end.dot(x)).dot(y) > 0) y.negate();
  return { h, x, y, z };
}
function gloves(rig, shape, lo, hi, step) {
  const tris = surface(shape, lo, hi, step);
  return ["L", "R"].flatMap((s) => {
    const F = handFrame(rig, s), hand = rig.index.get(`Bip01_${s}_Hand`), arm = rig.index.get(`Bip01_${s}_Forearm`);
    const fore = rig.pos(`Bip01_${s}_Forearm`).sub(F.h).normalize().negate();
    const flip = new T.Vector3().crossVectors(F.x, F.y).dot(F.z) < 0;
    const place = (v) => {
      const k = smooth(0.0, -0.03, v.p.x), ax = F.x.clone().lerp(fore, k).normalize();
      const dirv = (q, o) => o.addScaledVector(ax, q.x).addScaledVector(F.y, q.y).addScaledVector(F.z, q.z);
      return { p: dirv(v.p, F.h.clone()), n: dirv(v.n, new T.Vector3()).normalize(), u: v.p.x * 6 + 0.5, v: Math.atan2(v.p.z, v.p.y) / 6.28 + 0.5, w: k > 0.99 ? [[arm, 1]] : k < 0.01 ? [[hand, 1]] : [[hand, 1 - k], [arm, k]] };
    };
    return tris.map((t) => { const q = t.map(place); return flip ? [q[0], q[2], q[1]] : q; });
  });
}

/* ── Packing ── */
const chunks = []; let offset = 0;
const push = (arr) => { const pad = (4 - (offset % 4)) % 4; if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; } const at = offset; chunks.push(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)); offset += arr.byteLength; return at; };
function pack(rigId, tris) {
  const seen = new Map(), verts = [], idx = [];
  for (const t of tris) for (const v of t) {
    const k = `${key(v.p)}|${v.n.toArray().map((x) => Math.round(x * 30))}|${Math.round(v.u * 4096)},${Math.round(v.v * 4096)}`;
    if (!seen.has(k)) { seen.set(k, verts.length); verts.push(v); }
    idx.push(seen.get(k));
  }
  const n = verts.length, p = new Int16Array(n * 4), no = new Int8Array(n * 4), uv = new Float32Array(n * 2), j = new Uint8Array(n * 4), w = new Uint8Array(n * 4);
  verts.forEach((v, i) => {
    p.set([v.p.x, v.p.y, v.p.z].map((x) => Math.round((x / 2) * 32767)), i * 4);
    no.set(v.n.toArray().map((x) => Math.round(x * 127)), i * 4);
    uv.set([v.u, v.v], i * 2);
    const total = v.w.reduce((a, b) => a + b[1], 0); let left = 255;
    v.w.forEach(([b, x], k) => { j[i * 4 + k] = b; const q = k === v.w.length - 1 ? left : Math.min(left, Math.round((x / total) * 255)); w[i * 4 + k] = q; left -= q; });
  });
  return { rig: rigId, n, p: push(p), no: push(no), uv: push(uv), j: push(j), w: push(w), i: push(new Uint16Array(idx)), ni: idx.length };
}

/* ── Build ── */
const [M1, M2, M3, M4, F] = ["Sports_Male_01", "Sports_Male_02", "Sports_Male_03", "Sports_Male_04", "Sports_Female_02"].map(load);
const rigOf = (r) => ({
  bones: r.names, parent: r.parent,
  pos: r.rest.flatMap((m, i) => new T.Vector3().setFromMatrixPosition(r.parent[i] < 0 ? m : r.rest[r.parent[i]].clone().invert().multiply(m)).toArray().map((v) => +v.toFixed(5))),
  rot: r.rest.flatMap((m, i) => new T.Quaternion().setFromRotationMatrix(r.parent[i] < 0 ? m : r.rest[r.parent[i]].clone().invert().multiply(m)).toArray().map((v) => +v.toFixed(5))),
  grip: Object.fromEntries(["L", "R"].map((s) => { const f = handFrame(r, s), q = new T.Quaternion().setFromRotationMatrix(r.rest[r.index.get(`Bip01_${s}_Hand`)]).invert(); return [s, [f.x, f.y, f.z].map((v) => v.clone().applyQuaternion(q).toArray().map((x) => +x.toFixed(4)))]; })),
});
// The men share one skeleton but list its bones in different orders.
for (const r of [M2, M3, M4]) for (const v of new Set(Object.values(r.parts).flat(2))) v.w = v.w.map(([b, w]) => [M1.index.get(r.names[b]), w]);

const leg = (p) => Math.abs(p.x) < 0.34 && p.y < 1.06;
const armless = (p) => Math.abs(p.x) < 0.23 || p.y < 0.6;
const all = (r) => [...r.parts.body, ...r.parts.head];
const neckY = (r) => r.pos("Bip01_Neck").y;
const whites = (r) => garment(all(r), (p, v) => {
  const handish = v.w.some(([b, w]) => w > 0.4 && /Hand|Finger/.test(r.names[b])), headish = v.w.some(([b, w]) => w > 0.75 && /Head/.test(r.names[b]));
  return !handish && !headish && p.y > 0.13 && p.y < neckY(r) + 0.035;
}, (p) => 0.011 + folds(p) * 0.9 + (p.y < 0.55 && p.y > 0.42 ? 0.006 : 0), 2.4);
// Under a fencing suit only the hands show; leaving the rest out means it can never poke through.
const hands = (r) => r.parts.body.filter((t) => t.some((v) => v.w.some(([b, w]) => w > 0.25 && /Hand|Finger/.test(r.names[b]))));
const foot = (t) => t.every((v) => v.p.y < 0.15);
const shortsTri = (t) => { const v = (t[0].v + t[1].v + t[2].v) / 3, u = (t[0].u + t[1].u + t[2].u) / 3; return v > 1 - 95 / 480 && (u < 0.305 || u > 0.695); };

const parts = {
  bare: pack("m", M1.parts.body.filter((t) => !foot(t) && !t.every((v) => leg(v.p) && armless(v.p) && v.p.y > 0.80 && v.p.y < 1.035))),
  hands: pack("m", hands(M1)), handsF: pack("f", hands(F)),
  feet: pack("m", M1.parts.body.filter(foot)),
  shoes: pack("m", M4.parts.body.filter((t) => t.every((v) => v.p.y < 0.19))),
  boots: pack("m", garment(M1.parts.body, (p) => p.y > 0.07 && p.y < 0.34, (p) => 0.009 + 0.004 * smooth(0.3, 0.33, p.y), 4)), bareHead: pack("m", M1.parts.head),
  sport: pack("m", M4.parts.body), sportHead: pack("m", M4.parts.head),
  shorts: pack("m", M4.parts.body.filter(shortsTri).map((t) => t.map((v) => ({ ...v, p: v.p.clone().addScaledVector(v.n, 0.010) })))),
  jersey: pack("m", M2.parts.body), jerseyHead: pack("m", M2.parts.head),
  locks: pack("m", M3.parts.hair),
  pants: pack("m", garment(M1.parts.body, (p) => leg(p) && armless(p) && p.y > 0.075 && p.y < 1.03, (p) => 0.012 + 0.030 * smooth(0.95, 0.3, p.y) + folds(p) * 1.5)),
  // The swim trunks are always covered: leaving them out means they can never poke through.
  sash: pack("m", garment(M1.parts.body, (p) => armless(p) && p.y > 0.90 && p.y < 1.13, () => 0.019, 3)),
  whites: pack("m", whites(M1)), whitesF: pack("f", whites(F)),
  mask: pack("m", garment(M1.parts.head, (p, v) => v.w[0] && /Head/.test(M1.names[v.w[0][0]]) && p.y > 1.48 && p.y < 1.71 && v.v > 0.42, () => 0.007, 5)),
  glove: pack("m", gloves(M1, gloveShape, [-0.06, -0.085, -0.09], [0.18, 0.085, 0.10], 0.0085)), cuff: pack("m", gloves(M1, cuffShape, [-0.11, -0.075, -0.075], [0.03, 0.075, 0.075], 0.009)),
  gloveF: pack("f", gloves(F, gloveShape, [-0.06, -0.085, -0.09], [0.18, 0.085, 0.10], 0.0085)), cuffF: pack("f", gloves(F, cuffShape, [-0.11, -0.075, -0.075], [0.03, 0.075, 0.075], 0.009)),
  lady: pack("f", F.parts.body), ladyHead: pack("f", F.parts.head), ladyHair: pack("f", F.parts.hair),
};
await Promise.all([
  faces(), cloth(),
  ...[["Sports_Male_01", "m021_body", "bare", 1024], ["Sports_Male_04", "m026_body", "sport", 1024], ["Sports_Female_02", "f013_body", "lady", 1024], ["Sports_Female_02", "f013_head", "ladyHead", 2048], ["Sports_Male_02", "m301_body", "jersey", 1024]].flatMap(([d, id, out, size]) => [
    tex(d, `${id}_color`, size).then((i) => save(i, out, 80)), out === "jersey" ? null : tex(d, `${id}_normal`, 1024).then((i) => save(i, `${out}-n`, 84)),
  ]),
  tex("Sports_Male_03", "m300_opacity_color", 1024).then((i) => save(i, "locks", 82)),
  tex("Sports_Female_02", "f013_opacity_color", 1024).then((i) => save(i, "ladyHair", 82)),
]);
writeFileSync(`${OUT}/cast.json`, JSON.stringify({ rigs: { m: rigOf(M1), f: rigOf(F) }, tones: TONES, parts }));
writeFileSync(`${OUT}/cast.pack`, gzipSync(Buffer.concat(chunks), { level: 9 }));
for (const [k, v] of Object.entries(parts)) console.log(k, v.n, "verts", v.ni / 3, "tris");
console.log("cast.pack", (statSync(`${OUT}/cast.pack`).size / 1024 | 0) + " KB", JSON.stringify(TONES));
