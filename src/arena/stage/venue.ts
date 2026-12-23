import * as T from "three";
import { GroundedSkybox } from "three/examples/jsm/objects/GroundedSkybox.js";
import type { Sport } from "../game/rules";
import { pack, texture } from "./cast";
import { quality } from "./quality";

/* Photographed venues (Poly Haven HDRIs) projected onto real ground, plus
   ropes, floor shadows, stage lighting and spectators. */

export interface VenueSpec {
  gap: number;                       // between the fighters
  cam: { z: number; y: number; look: number; fov: number };
  photo: { yaw: number; height: number; radius: number; z: number; dim: number; blur: number };
  env: number;                       // image-based light
  key: { pos: [number, number, number]; power: number; color: string };
  fill: number;
  shadow: number;
  crowd: { rows: number; near: number; arc: number; step: number; y: number; light: number };
}
export const VENUES: Record<Sport, VenueSpec> = {
  boxing: { gap: 0.98, cam: { z: 3.15, y: 1.42, look: 1.02, fov: 40 }, photo: { yaw: 0.35, height: 1.6, radius: 9, z: 1.3, dim: 0.17, blur: 2.4 }, env: 0.26, key: { pos: [1.4, 4.4, 2.2], power: 62, color: "#fff1df" }, fill: 0.18, shadow: 0.6, crowd: { rows: 5, near: 3.3, arc: 1.3, step: 0.46, y: -0.78, light: 0.17 } },
  kungfu: { gap: 1.12, cam: { z: 3.5, y: 1.35, look: 1.0, fov: 40 }, photo: { yaw: 2.6, height: 1.6, radius: 11, z: 1.5, dim: 0.40, blur: 1.8 }, env: 0.42, key: { pos: [-2.4, 4.2, 2.6], power: 70, color: "#fff4e2" }, fill: 0.3, shadow: 0.5, crowd: { rows: 0, near: 6.2, arc: 1.1, step: 0.62, y: 0, light: 0.55 } },
  fencing: { gap: 2.35, cam: { z: 4.3, y: 1.45, look: 0.98, fov: 36 }, photo: { yaw: 2.2, height: 1.7, radius: 26, z: 2, dim: 0.085, blur: 1.6 }, env: 0.24, key: { pos: [0.6, 5.2, 3.2], power: 130, color: "#f4f6ff" }, fill: 0.3, shadow: 0.6, crowd: { rows: 6, near: 9.6, arc: 1.0, step: 0.5, y: -1.1, light: 0.045 } },
  archery: { gap: 5.2, cam: { z: 6.9, y: 1.6, look: 1.12, fov: 31 }, photo: { yaw: 0, height: 1.65, radius: 90, z: 3, dim: 0.95, blur: 1.2 }, env: 1.15, key: { pos: [4, 6, 4], power: 0, color: "#fff0d6" }, fill: 0.2, shadow: 0.5, crowd: { rows: 2, near: 19, arc: 0.9, step: 0.55, y: 0, light: 0.8 } },
};

/* Light and reflections, blurred in advance for every roughness (tools/dev/bake-env.html). */
const envs = new Map<string, Promise<T.Texture>>();
function environment(id: Sport) {
  let e = envs.get(id);
  if (!e) {
    e = pack(`/venues/${id}-env.pack`).then((b) => {
      let at = 0;
      const cube = (n: number) => Array.from({ length: 6 }, () => { const d = new T.DataTexture(new Uint32Array(b, at, n * n) as unknown as BufferSource & Uint8Array, n, n, T.RGBFormat, T.UnsignedInt5999Type); at += n * n * 4; return d; });
      const make = (n: number) => { const c = new T.CubeTexture(cube(n) as unknown as HTMLImageElement[], T.CubeReflectionMapping, T.ClampToEdgeWrapping, T.ClampToEdgeWrapping, T.LinearFilter, T.LinearMipmapLinearFilter, T.RGBFormat, T.UnsignedInt5999Type); c.flipY = false; return c; };
      const t = make(64);
      t.mipmaps = [32, 16, 8].map(make) as unknown as T.CubeTexture["mipmaps"];
      t.generateMipmaps = false; t.isPMREMTexture = true; t.needsUpdate = true;
      return t;
    });
    e.catch(() => envs.delete(id));
    envs.set(id, e);
  }
  return e;
}

export interface Venue { group: T.Group; env: T.Texture; key: T.SpotLight | T.DirectionalLight; rims: T.SpotLight[]; photo: T.Mesh; crowd: Crowd | null; dispose(): void }

// Gym and hall are seen out of focus: their half-size photos look the same.
const photoOf = (sport: Sport, small: boolean, grand = false) => `/venues/${sport === "boxing" && grand ? "fencing" : sport}${small || sport === "boxing" || sport === "fencing" ? "-s" : ""}.webp`;
/** Load a venue's pictures ahead of time; `buildVenue` then finds them ready. */
export function prefetchVenue(sport: Sport, small: boolean, grand: boolean) {
  environment(sport).catch(() => {});
  for (const t of [photoOf(sport, small, grand), ...(VENUES[sport].crowd.rows ? ["/venues/crowd.webp"] : [])]) texture(t).catch(() => {});
}

export async function buildVenue(sport: Sport, accent: string, o: { small: boolean; crowd: boolean; grand?: boolean }): Promise<Venue> {
  // Title fights leave the gym for the big arena.
  const v = VENUES[sport], place = sport === "boxing" && o.grand ? "fencing" : sport, yaw = place === sport ? v.photo.yaw : 2.2, group = new T.Group(), junk: { dispose(): void }[] = [];
  const [env, map, crowd] = await Promise.all([
    environment(sport), texture(photoOf(sport, o.small, o.grand)),
    o.crowd && v.crowd.rows ? Crowd.create(v) : null,
  ]);
  map.wrapS = T.RepeatWrapping;
  const photo = new GroundedSkybox(map, v.photo.height, v.photo.radius, 48);
  photo.position.set(0, v.photo.height - 0.004, v.photo.z);
  photo.rotation.y = yaw;
  const pm = photo.material as T.MeshBasicMaterial;
  pm.toneMapped = false; pm.fog = false;
  pm.color.setScalar(v.photo.dim);
  // Soft focus above the horizon, sharp where the fighters stand.
  pm.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying float vUp;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvUp = position.y;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vUp;")
      .replace("#include <map_fragment>", `diffuseColor *= texture2D(map, vMapUv, ${Math.max(0, v.photo.blur - (photoOf(sport, o.small, o.grand).endsWith("-s.webp") ? 1 : 0)).toFixed(2)} * smoothstep(${(-v.photo.height * 0.9).toFixed(2)}, 0.0, vUp));`);
  };
  photo.renderOrder = -10;
  group.add(photo); junk.push(photo.geometry, pm);

  const floor = new T.Mesh(new T.PlaneGeometry(30, 16), new T.ShadowMaterial({ opacity: v.shadow }));
  floor.visible = sport !== "boxing" && sport !== "fencing"; // those stages bring their own floor
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; floor.renderOrder = -5;
  group.add(floor); junk.push(floor.geometry, floor.material);

  if (sport === "boxing") {
    group.add(ring(junk));
    // The ring is raised: its canvas hides the legs of the people behind it,
    // and beyond it the floor drops into darkness.
    const cloth = await texture("cloth-n", false, true);
    const map = canvasArt(), deck = new T.Mesh(new T.PlaneGeometry(6.1, 6.1).rotateX(-Math.PI / 2), new T.MeshStandardMaterial({ map, normalMap: cloth, normalScale: new T.Vector2(0.10, 0.10), roughness: 0.86 }));
    deck.position.set(0, -0.004, 0.92); deck.receiveShadow = true; deck.renderOrder = -9;
    const pit = new T.Mesh(new T.PlaneGeometry(40, 6).translate(0, -3, 0), new T.MeshBasicMaterial({ color: "#040405", depthWrite: false, toneMapped: false }));
    pit.position.set(0, 0.25, -3.2); pit.renderOrder = -9.5;
    const skirt = new T.Mesh(new T.PlaneGeometry(40, 12).rotateX(-Math.PI / 2), pit.material);
    skirt.position.set(0, -0.35, 1); skirt.renderOrder = -9.4;
    group.add(deck, pit, skirt); junk.push(map, deck.geometry, deck.material, pit.geometry, pit.material, skirt.geometry);
  }
  if (sport === "fencing") group.add(piste(junk, env));
  if (crowd) group.add(crowd.mesh);

  /* Lights: one key with shadows, two coloured rims from behind. */
  let key: T.SpotLight | T.DirectionalLight;
  if (sport === "archery") { key = new T.DirectionalLight(v.key.color, 2.6); } else { key = new T.SpotLight(v.key.color, v.key.power, 14, 0.62, 0.7, 1.7); }
  key.position.set(...v.key.pos);
  key.target.position.set(0, 0.7, 0);
  key.castShadow = quality().shadow > 0;
  key.shadow.mapSize.setScalar(quality().shadow || 512);
  key.shadow.bias = -0.0004; key.shadow.normalBias = 0.012; key.shadow.radius = 5;
  if (key instanceof T.DirectionalLight) { const c = key.shadow.camera; c.left = -5; c.right = 5; c.top = 4; c.bottom = -3; c.near = 1; c.far = 20; }
  const tint = new T.Color(accent).lerp(new T.Color("#ffffff"), sport === "fencing" ? 0.85 : 0.45);
  // The coloured back light costs a pass over every lit pixel: two lamps, one, or none.
  const lamps = sport === "archery" ? [] : quality().rich ? [-1, 1] : [];
  const rims = lamps.map((s) => {
    const l = new T.SpotLight(tint, 46, 12, 0.7, 0.8, 1.7);
    l.position.set(s * 3.2, 3.4, -3.0); l.target.position.set(s * -0.3, 1.1, 0);
    group.add(l, l.target);
    return l;
  });
  const fill = new T.HemisphereLight("#cfd8e6", "#4a3a34", v.fill * (quality().rich || sport === "archery" ? 1 : 1.9));
  group.add(key, key.target, fill);
  return { group, env, key, rims, photo, crowd, dispose() { junk.forEach((j) => j.dispose()); crowd?.dispose(); key.dispose(); rims.forEach((l) => l.dispose()); } };
}

/** Ring canvas: worn cloth with the house logo in the middle. */
function canvasArt() {
  const N = 2048, px = quality().rich ? 1536 : 1024, cv = document.createElement("canvas"); cv.width = cv.height = px;
  const c = cv.getContext("2d")!;
  c.scale(px / N, px / N);
  c.fillStyle = "#59616e"; c.fillRect(0, 0, N, N);
  // Trodden grime, scuffs and old sweat.
  for (let i = 0; i < 140; i++) { const x = N / 2 + (Math.random() - 0.5) * N * 0.9, y = N * 0.42 + (Math.random() - 0.5) * N * 0.7, r = 30 + Math.random() * 190, g = c.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, `rgba(${Math.random() < 0.6 ? "58,54,52" : "150,158,170"},${0.03 + Math.random() * 0.05})`); g.addColorStop(1, "rgba(0,0,0,0)"); c.fillStyle = g; c.fillRect(x - r, y - r, 2 * r, 2 * r); }
  c.lineCap = "round";
  for (let i = 0; i < 260; i++) { const x = N * (0.15 + Math.random() * 0.7), y = N * (0.1 + Math.random() * 0.6), a = Math.random() * 6.3, l = 8 + Math.random() * 60; c.strokeStyle = `rgba(30,30,34,${Math.random() * 0.13})`; c.lineWidth = 1 + Math.random() * 4; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + Math.cos(a) * l, y + Math.sin(a) * l, x + Math.cos(a + 0.5) * l * 1.5, y + Math.sin(a + 0.5) * l * 1.5); c.stroke(); }
  c.save(); c.translate(N / 2, N * 0.36); c.globalAlpha = 0.82;
  c.strokeStyle = "#9b1520"; c.lineWidth = 16; c.beginPath(); c.arc(0, 0, 390, 0, 7); c.stroke();
  c.fillStyle = "#0b0c10"; c.font = "italic 900 230px Impact, 'Arial Black', sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText("KEYKO", -8, 8);
  c.restore();
  c.strokeStyle = "#8d1a22"; c.lineWidth = 90; c.strokeRect(0, 0, N, N);
  const t = new T.CanvasTexture(cv); t.colorSpace = T.SRGBColorSpace; t.anisotropy = quality().rich ? 16 : 8;
  return t;
}

/** Four posts and four ropes, matched to the canvas in the photograph. */
function ring(junk: { dispose(): void }[]) {
  const g = new T.Group(), half = 2.55, back = -1.95, front = 3.6;
  const corners: [number, number, string][] = [[-half, back, "#b01722"], [half, back, "#16389c"], [half, front, "#e8e5de"], [-half, front, "#e8e5de"]];
  const post = new T.CylinderGeometry(0.05, 0.05, 1.42, 20), pad = new T.CapsuleGeometry(0.105, 1.06, 6, 20);
  junk.push(post, pad);
  const steel = new T.MeshStandardMaterial({ color: "#8f9399", metalness: 0.9, roughness: 0.35 });
  junk.push(steel);
  for (const [x, z, color] of corners.slice(0, 2)) {
    const p = new T.Mesh(post, steel); p.position.set(x * 1.03, 0.70, z - 0.08);
    const m = new T.MeshStandardMaterial({ color, roughness: 0.38 });
    const c = new T.Mesh(pad, m); c.position.set(x, 0.74, z);
    p.castShadow = c.castShadow = c.receiveShadow = true; g.add(p, c); junk.push(m);
  }
  [0.42, 0.72, 1.02, 1.30].forEach((y, i) => {
    const m = new T.MeshStandardMaterial({ color: ["#e6e3dc", "#a9141f", "#e6e3dc", "#17399f"][i], roughness: 0.36 });
    junk.push(m);
    for (let s = 0; s < 4; s++) {
      const [ax, az] = corners[s]!, [bx, bz] = corners[(s + 1) % 4]!;
      if (s === 2) continue; // the camera's own side
      const a = new T.Vector3(ax, y, az), b = new T.Vector3(bx, y, bz), mid = a.clone().lerp(b, 0.5); mid.y -= 0.035;
      const geo = new T.TubeGeometry(new T.QuadraticBezierCurve3(a, mid, b), 24, 0.0155, 10); junk.push(geo);
      const rope = new T.Mesh(geo, m); rope.castShadow = true; g.add(rope);
    }
  });
  const tie = new T.BoxGeometry(0.035, 0.90, 0.012), tm = new T.MeshStandardMaterial({ color: "#e6e3dc", roughness: 0.7 }); junk.push(tie, tm);
  for (const x of [-0.85, 0.85]) { const t = new T.Mesh(tie, tm); t.position.set(x, 0.84, back + 0.018); g.add(t); }
  return g;
}

/** Raised metal fencing strip with its lines, on a dark stage. */
function piste(junk: { dispose(): void }[], envMap: T.Texture) {
  const g = new T.Group();
  const cv = document.createElement("canvas"); cv.width = 2048; cv.height = 256;
  const c = cv.getContext("2d")!;
  c.fillStyle = "#6d747c"; c.fillRect(0, 0, 2048, 256);
  for (let i = 0; i < 2600; i++) { c.fillStyle = `rgba(${Math.random() < 0.5 ? "255,255,255" : "0,0,0"},${Math.random() * 0.05})`; c.fillRect(Math.random() * 2048, Math.random() * 256, 20 + Math.random() * 160, 1); }
  c.fillStyle = "#f2f2ee";
  for (const x of [1024, 1024 - 293, 1024 + 293, 1024 - 732, 1024 + 732]) c.fillRect(x - 5, 0, 10, 256);
  c.fillRect(0, 0, 2048, 6); c.fillRect(0, 250, 2048, 6);
  const map = new T.CanvasTexture(cv); map.colorSpace = T.SRGBColorSpace; map.anisotropy = 8;
  const top = new T.MeshStandardMaterial({ map, metalness: 0.4, roughness: 0.55, envMap, envMapIntensity: 0.07 }), side = new T.MeshStandardMaterial({ color: "#15161a", roughness: 0.6 });
  const strip = new T.Mesh(new T.BoxGeometry(14, 0.12, 1.75), [side, side, top, side, side, side]);
  strip.position.y = -0.06; strip.receiveShadow = true;
  const stage = new T.Mesh(new T.CylinderGeometry(9, 9, 0.3, 48), new T.MeshStandardMaterial({ color: "#0b0c0f", roughness: 0.62, envMap, envMapIntensity: 0.03 }));
  stage.position.y = -0.27; stage.receiveShadow = true;
  g.add(stage, strip); junk.push(map, top, side, strip.geometry, stage.geometry, stage.material as T.Material);
  return g;
}

/* ── Spectators ──────────────────────────────────────────────
   The same athletes, filmed once into a sprite sheet while they clap and
   cheer (tools/dev/film-crowd.ts), shown as a few hundred cheap cut-outs. */
const PEOPLE = 5;

export class Crowd {
  readonly mesh: T.InstancedMesh;
  private mat: T.ShaderMaterial;
  static async create(v: VenueSpec) { return new Crowd(await texture("/venues/crowd.webp"), v); }
  private constructor(map: T.Texture, v: VenueSpec) {
    const seats: { p: T.Vector3; s: number }[] = [];
    let seed = 5; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let row = 0; row < v.crowd.rows; row++) {
      const R = v.crowd.near + row * 0.75, n = Math.floor((2 * v.crowd.arc * R) / v.crowd.step);
      for (let i = 0; i <= n; i++) {
        const a = -v.crowd.arc + (i / n) * 2 * v.crowd.arc + (row % 2) * 0.05;
        seats.push({ p: new T.Vector3(Math.sin(a) * R * 1.35 + (rnd() - 0.5) * 0.18, v.crowd.y + row * 0.22 + (rnd() - 0.5) * 0.08, 0.6 - Math.cos(a) * R + (rnd() - 0.5) * 0.25), s: 0.94 + rnd() * 0.12 });
      }
    }
    seats.sort((a, b) => a.p.z - b.p.z);
    const geo = new T.PlaneGeometry(1.24, 2.48).translate(0, 1.14, 0);
    const info = new Float32Array(seats.length * 4);
    this.mat = new T.ShaderMaterial({
      transparent: true, depthWrite: false, toneMapped: false,
      uniforms: { map: { value: map }, time: { value: 0 }, heat: { value: 0.2 }, light: { value: v.crowd.light }, flash: { value: 0 } },
      vertexShader: `attribute vec4 info; uniform float time, heat; varying vec2 vUv; varying float vTone; varying vec3 vDye;
        void main() {
          float wild = step(info.y, heat * 1.15);                         // cheers once it gets loud enough
          float clip = wild * (1.0 + step(0.5, fract(info.y * 7.0)));
          float f = floor(mod(time * (7.0 + 3.0 * wild) + info.z * 8.0, 8.0));
          float cell = (info.x * 3.0 + clip) * 8.0 + f;
          vec2 at = vec2(mod(cell, 16.0), floor(cell / 16.0));
          vec2 u = uv; if (info.w < 0.5) u.x = 1.0 - u.x;
          vUv = (at + mix(vec2(0.01), vec2(0.99), u)) / vec2(16.0, 8.0);
          vTone = 0.6 + 0.7 * fract(info.z * 13.0);
          float h = fract(info.y * 31.0); vDye = mix(vec3(0.55), 0.5 + 0.5 * cos(6.283 * (h + vec3(0.0, 0.33, 0.67))), 0.55 * fract(info.w * 5.0)) * (0.35 + 0.9 * fract(info.z * 29.0));
          vec4 p = instanceMatrix * vec4(position, 1.0);
          p.y += wild * abs(sin(time * 5.5 + info.z * 20.0)) * 0.07 * heat;
          gl_Position = projectionMatrix * modelViewMatrix * p;
        }`,
      fragmentShader: `uniform sampler2D map; uniform float light, flash; varying vec2 vUv; varying float vTone; varying vec3 vDye;
        void main() { vec4 c = texture2D(map, vUv, 0.7); if (c.a < 0.05) discard; vec3 t = c.rgb;
          float skin = smoothstep(0.02, 0.09, (t.r - t.b) - abs(t.b - t.g) * 0.4) * step(t.b, t.g); // everyone brings their own clothes
          t = mix(vDye * (dot(t, vec3(0.3, 0.6, 0.1)) * 1.5 + 0.015), t, skin);
          gl_FragColor = vec4(t * light * vTone * (1.0 + flash), c.a); #include <colorspace_fragment>
        }`.replace("; #include", ";\n#include"),
    });
    this.mesh = new T.InstancedMesh(geo, this.mat, seats.length);
    const m = new T.Matrix4(), q = new T.Quaternion();
    seats.forEach(({ p, s }, i) => {
      q.setFromAxisAngle(new T.Vector3(0, 1, 0), Math.atan2(-p.x, 3 - p.z) * 0.8);
      this.mesh.setMatrixAt(i, m.compose(p, q, new T.Vector3(s, s, s)));
      info.set([Math.floor(rnd() * PEOPLE), rnd(), rnd(), rnd()], i * 4);
    });
    geo.setAttribute("info", new T.InstancedBufferAttribute(info, 4));
    this.mesh.frustumCulled = false;
    this.mesh.boundingSphere = new T.Sphere(new T.Vector3(0, 1, -5), 20);
    this.mesh.renderOrder = -8;
  }
  update(dt: number, heat: number, flash: number) { this.mat.uniforms.time!.value += dt; this.mat.uniforms.heat!.value = heat; this.mat.uniforms.flash!.value = flash; }
  dispose() { this.mesh.geometry.dispose(); this.mat.dispose(); this.mesh.dispose(); }
}
