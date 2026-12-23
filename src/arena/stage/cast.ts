import * as T from "three";
import { quality } from "./quality";

/* Loads the packed athletes (see tools/build-cast.mjs) and their motion data. */

const ROOT = "/fighters/";
/** Bump after rebuilding anything in public/fighters or public/venues: they are cached for a year. */
const VERSION = 2;
export const asset = (path: string) => `${path}?v=${VERSION}`;

export type RigId = "m" | "f";
export interface Rig {
  bones: string[]; parent: number[]; pos: number[]; rot: number[];
  grip: Record<"L" | "R", [number[], number[], number[]]>;
}
interface Part { rig: RigId; n: number; p: number; no: number; uv: number; j: number; w: number; i: number; ni: number }
interface Clip { at: number; n: number; impact?: number }
export interface Moves { fps: number; bones: string[]; clips: Record<string, Clip>; data: Int16Array }
export interface Cast {
  rigs: Record<RigId, Rig>;
  tones: Record<string, [number, number, number]>;
  moves(rig: RigId): Promise<Moves>;
  geometry(part: string): T.BufferGeometry;
}

async function get(f: string) { const r = await fetch(asset(f)); if (!r.ok) throw new Error(`${f}: ${r.status}`); return r; }
/** Packs are gzipped at build time, since hosts don't compress unknown binaries. */
export async function pack(f: string) {
  const b = await (await get(f)).arrayBuffer(), h = new Uint8Array(b, 0, 2);
  if (h[0] !== 0x1f || h[1] !== 0x8b) return b; // the server already unpacked it
  return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
const json = async (f: string) => (await get(ROOT + f)).json();

let castPromise: Promise<Cast> | null = null;
export function loadCast(): Promise<Cast> {
  return (castPromise ??= build().catch((e) => { castPromise = null; throw e; }));
}

async function build(): Promise<Cast> {
  const [head, buf] = await Promise.all([json("cast.json"), pack(`${ROOT}cast.pack`)]);
  const moves: Partial<Record<RigId, Promise<Moves>>> = {};
  const parts = head.parts as Record<string, Part>;
  const cache = new Map<string, T.BufferGeometry>();
  return {
    rigs: head.rigs, tones: head.tones,
    moves: (rig) => (moves[rig] ??= Promise.all([json(`moves-${rig}.json`), pack(`${ROOT}moves-${rig}.pack`)]).then(([h, b]) => ({ ...h, data: new Int16Array(b) }))),
    geometry(name) {
      let g = cache.get(name);
      if (g) return g;
      const p = parts[name]!;
      g = new T.BufferGeometry();
      // Positions are stored as int16 over ±2 m; unpack so skinning stays in metres.
      const raw = new Int16Array(buf, p.p, p.n * 4), pos = new Float32Array(p.n * 3);
      for (let i = 0; i < p.n; i++) for (let c = 0; c < 3; c++) pos[i * 3 + c] = (raw[i * 4 + c]! / 32767) * 2;
      g.setAttribute("position", new T.BufferAttribute(pos, 3));
      g.setAttribute("normal", new T.BufferAttribute(new Int8Array(buf, p.no, p.n * 4), 4, true));
      g.setAttribute("uv", new T.BufferAttribute(new Float32Array(buf, p.uv, p.n * 2), 2));
      g.setAttribute("skinIndex", new T.BufferAttribute(new Uint8Array(buf, p.j, p.n * 4), 4));
      g.setAttribute("skinWeight", new T.BufferAttribute(new Uint8Array(buf, p.w, p.n * 4), 4, true));
      g.setIndex(new T.BufferAttribute(new Uint16Array(buf, p.i, p.ni), 1));
      cache.set(name, g);
      return g;
    },
  };
}

/** Decodes off the main thread, so loading a fight never freezes typing. */
async function bitmap(url: string, width?: number): Promise<T.Texture> {
  if (typeof createImageBitmap !== "function") return new T.TextureLoader().loadAsync(asset(url));
  const r = await get(url);
  const t = new T.Texture(await createImageBitmap(await r.blob(), { imageOrientation: "flipY", premultiplyAlpha: "none", colorSpaceConversion: "none", ...(width ? { resizeWidth: width, resizeHeight: width, resizeQuality: "medium" as const } : {}) }) as unknown as HTMLImageElement);
  t.flipY = false; t.needsUpdate = true;
  return t;
}

const textures = new Map<string, Promise<T.Texture>>();
export function texture(name: string, srgb = true, repeat = false): Promise<T.Texture> {
  let t = textures.get(name);
  if (!t) {
    // Skins are filmed close up only on strong machines; elsewhere a quarter of the memory will do.
    const width = quality().level < 2 && !name.startsWith("/") && name !== "cloth-n" ? (name.endsWith("-n") ? 512 : 1024) : undefined;
    t = bitmap(name.startsWith("/") ? name : `${ROOT}${name}.webp`, width).then((x) => {
      if (srgb) x.colorSpace = T.SRGBColorSpace;
      x.anisotropy = quality().rich ? 8 : 4;
      if (repeat) x.wrapS = x.wrapT = T.RepeatWrapping;
      return x;
    });
    t.catch(() => textures.delete(name));
    textures.set(name, t);
  }
  return t;
}
