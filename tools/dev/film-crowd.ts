// Films the spectators into one sprite sheet (public/venues/crowd.webp).
// Open tools/dev/film.html while `npm run dev` and tools/dev/save.mjs are running.
import * as T from "three";
import { loadCast, texture, type Cast } from "../../src/arena/stage/cast";
import { Body, Pose } from "../../src/arena/stage/body";

const COLS = 16, ROWS = 8, CELL_W = 128, CELL_H = 256, FRAMES = 8;
const WHO: { body: string; head: string; tex: string; face: string; rig: "m" | "f"; hair?: string }[] = [
  { body: "jersey", head: "jerseyHead", tex: "jersey", face: "head2", rig: "m" },
  { body: "sport", head: "sportHead", tex: "sport", face: "head4", rig: "m" },
  { body: "lady", head: "ladyHead", tex: "lady", face: "ladyHead", rig: "f", hair: "ladyHair" },
  { body: "jersey", head: "jerseyHead", tex: "jersey", face: "head3", rig: "m", hair: "locks" },
  { body: "sport", head: "sportHead", tex: "sport", face: "head1", rig: "m" },
];
async function film(r: T.WebGLRenderer, cast: Cast): Promise<T.WebGLRenderTarget> {
    const mats = new Map<string, T.Texture>();
    await Promise.all([...new Set(WHO.flatMap((w) => [w.tex, w.face, w.hair ?? w.tex]))].map(async (n) => mats.set(n, await texture(n))));
    const target = new T.WebGLRenderTarget(COLS * CELL_W, ROWS * CELL_H, { colorSpace: T.SRGBColorSpace, generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter, samples: 4 });
    const s = new T.Scene(), cam = new T.OrthographicCamera(-0.62, 0.62, 2.38, -0.10, 0.1, 10);
    cam.position.z = 4;
    const l = new T.DirectionalLight("#fff", 2.6); l.position.set(1.5, 4, 2.5); s.add(l, new T.HemisphereLight("#dfe6f2", "#554438", 1.5));
    // Filmed a clip at a time with pauses in between, so the page stays responsive.
    const shoot = (fn: () => void) => {
      const old = { t: r.getRenderTarget(), a: r.getClearAlpha(), c: r.getClearColor(new T.Color()), auto: r.autoClear, tm: r.toneMapping, sh: r.shadowMap.enabled };
      r.setRenderTarget(target); r.setClearColor(0, 0); r.autoClear = false; r.toneMapping = T.NoToneMapping; r.shadowMap.enabled = false;
      fn();
      target.viewport.set(0, 0, target.width, target.height);
      r.setRenderTarget(old.t); r.setClearColor(old.c, old.a); r.autoClear = old.auto; r.toneMapping = old.tm; r.shadowMap.enabled = old.sh;
    };
    shoot(() => r.clear());
    for (const [i, w] of WHO.entries()) {
      const body = new Body(cast.rigs[w.rig], await cast.moves(w.rig)), pose = new Pose(body.n), g = new T.Group();
      g.add(body.bones[0]!);
      const put = (part: string, tex: string, hair = false) => { const m = new T.SkinnedMesh(cast.geometry(part), new T.MeshLambertMaterial({ map: mats.get(tex)!, ...(hair ? { alphaTest: 0.4, side: T.DoubleSide } : {}) })); m.bind(body.skeleton, new T.Matrix4()); m.frustumCulled = false; g.add(m); };
      put(w.body, w.tex); put(w.head, w.face); if (w.hair) put(w.hair, w.hair, true);
      s.add(g);
      for (const [c, clip] of ["clap", "cheer", "cheer2"].entries()) {
        const n = body.moves.clips[clip]!.n / body.moves.fps;
        shoot(() => {
          for (let f = 0; f < FRAMES; f++) {
            pose.q.set(body.rest.q);
            body.sample(clip, 0.3 + (f / FRAMES) * Math.min(n, c ? 1.6 : 0.9), pose);
            pose.root.x = pose.root.z = 0;
            body.apply(pose);
            const cell = (i * 3 + c) * FRAMES + f, x = cell % COLS, y = Math.floor(cell / COLS);
            target.viewport.set(x * CELL_W, y * CELL_H, CELL_W, CELL_H);
            r.setRenderTarget(target);
            r.render(s, cam);
          }
        });
        await new Promise((ok) => setTimeout(ok, 0));
      }
      s.remove(g);
      body.skeleton.dispose();
    }
    return target;
}


export async function filmCrowd() {
  const r = new T.WebGLRenderer({ antialias: true }), t = await film(r, await loadCast()), W = t.width, H = t.height;
  const px = new Uint8Array(W * H * 4); r.readRenderTargetPixels(t, 0, 0, W, H, px);
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const c = cv.getContext("2d")!, out = c.createImageData(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, o = ((H - 1 - y) * W + x) * 4, al = px[i + 3]! / 255;
    for (let k = 0; k < 3; k++) out.data[o + k] = al ? Math.min(255, px[i + k]! / al) : 0;
    out.data[o + 3] = px[i + 3]!;
  }
  c.putImageData(out, 0, 0);
  // toDataURL, not toBlob: Chrome postpones toBlob for as long as the window is covered.
  return new Blob([Uint8Array.from(atob(cv.toDataURL("image/webp", 0.82).split(",")[1]!), (x) => x.charCodeAt(0))]);
}
