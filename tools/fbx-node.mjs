// Lets three's FBX/BVH/TGA loaders run in Node (no DOM, textures ignored).
import { readFileSync } from "node:fs";
globalThis.window ??= globalThis;
globalThis.document ??= { createElementNS: () => ({ addEventListener() {}, removeEventListener() {}, set src(_v) {} }) };
globalThis.self ??= globalThis;
const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
const { BVHLoader } = await import("three/examples/jsm/loaders/BVHLoader.js");
export const readFbx = (file) => {
  const b = readFileSync(file);
  return new FBXLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), "");
};
export const readBvh = (file) => new BVHLoader().parse(readFileSync(file, "utf8"));
