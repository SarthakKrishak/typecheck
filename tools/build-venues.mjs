// Poly Haven HDRIs -> public/venues/<id>.webp (what you see) + tools/hdr/<id>.hdr (what lights the fighters; see dev/bake-env.html).
//   node tools/build-venues.mjs <assets folder>
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import * as T from "three";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";

const SRC = process.argv[2];
const VENUES = { boxing: ["basement_boxing_ring", 1], kungfu: ["old_hall", 1], fencing: ["circus_arena", 1], archery: ["stadium_01", 1] };
mkdirSync("public/venues", { recursive: true });

const aces = (x) => Math.min(1, Math.max(0, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)));

function writeHdr(file, w, h, px) {
  const head = Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${h} +X ${w}\n`);
  const out = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const m = Math.max(px[i * 3], px[i * 3 + 1], px[i * 3 + 2]);
    if (m < 1e-6) continue;
    const e = Math.ceil(Math.log2(m) + 1e-9), s = 256 / 2 ** e;
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.min(255, px[i * 3 + c] * s);
    out[i * 4 + 3] = e + 128;
  }
  writeFileSync(file, Buffer.concat([head, out]));
}

for (const [id, [name, gain]] of Object.entries(VENUES)) {
  const b = readFileSync(join(SRC, "hdri", `${name}.hdr`));
  const { data, width: W, height: H } = new HDRLoader().setDataType(T.FloatType).parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const lum = [];
  for (let i = 0; i < W * H; i += 97) lum.push(0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]);
  lum.sort((x, y) => x - y);
  const mid = lum[lum.length * 0.7 | 0];
  const k = (0.32 / mid) * gain;
  const ldr = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) ldr[i * 3 + c] = Math.round(255 * aces(data[i * 4 + c] * k * 0.8) ** (1 / 2.2));
  await sharp(ldr, { raw: { width: W, height: H, channels: 3 } }).webp({ quality: 78 }).toFile(`public/venues/${id}.webp`);
  await sharp(ldr, { raw: { width: W, height: H, channels: 3 } }).resize(2048).webp({ quality: 74 }).toFile(`public/venues/${id}-s.webp`);
  const w = 256, h = 128, f = W / w, env = new Float32Array(w * h * 3);
  for (let y = 0; y < h * f; y++) for (let x = 0; x < W; x++) { const o = ((y / f | 0) * w + (x / f | 0)) * 3, i = (y * W + x) * 4; for (let c = 0; c < 3; c++) env[o + c] += data[i + c] * k / (f * f); }
  writeHdr(`tools/hdr/${id}.hdr`, w, h, env);
  console.log(id, W, H, "mid", mid.toFixed(3), "max", lum.at(-1).toFixed(1), ...["", "-s"].map((s) => (statSync(`public/venues/${id}${s}.webp`).size / 1024 | 0) + "KB"));
}
