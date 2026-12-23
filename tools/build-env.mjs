// Packs the reflection cubes baked by tools/dev/bake-env.html:  node tools/build-env.mjs <folder>
// Half floats in, shared-exponent RGB (4 bytes a pixel) out: public/venues/<id>-env.pack, levels 64 to 8.
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
const half = (h) => { const e = (h >> 10) & 31, m = h & 1023; return (h & 0x8000 ? 0 : 1) * (e === 0 ? m * 2 ** -24 : e === 31 ? 65504 : (1 + m / 1024) * 2 ** (e - 15)); };
const rgb9e5 = (r, g, b) => { const top = Math.max(r, g, b, 1e-9); let e = Math.max(-16, Math.floor(Math.log2(top))) + 16; if (Math.round(top / 2 ** (e - 24)) > 511) e++; const d = 2 ** (e - 24), q = (v) => Math.min(511, Math.round(v / d)); return ((e << 27) | (q(b) << 18) | (q(g) << 9) | q(r)) >>> 0; };
for (const id of ["boxing", "kungfu", "fencing", "archery"]) {
  const f = readFileSync(`${process.argv[2]}/${id}.env`), px = new Uint16Array(f.buffer, f.byteOffset, f.length / 2), out = new Uint32Array(px.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = rgb9e5(half(px[i * 4]), half(px[i * 4 + 1]), half(px[i * 4 + 2]));
  const z = gzipSync(Buffer.from(out.buffer), { level: 9 });
  writeFileSync(`public/venues/${id}-env.pack`, z); console.log(id, out.length, z.length);
}
