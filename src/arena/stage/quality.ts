/* How much this device can draw. Decided once from a short graphics test,
   remembered, and corrected if real fights turn out slower than expected. */

export interface Quality {
  level: 0 | 1 | 2;
  /** Most pixels to draw per frame; the browser scales the picture up. */
  pixels: number;
  /** Shadow map size; 0 = a soft blob under each fighter. */
  shadow: number;
  /** Sweat sheen, lacquered gloves, coloured lights from behind. */
  rich: boolean;
  antialias: boolean;
  /** Shortest time between frames, ms. */
  frame: number;
}
const LEVELS: Quality[] = [
  { level: 0, pixels: 420_000, shadow: 0, rich: false, antialias: false, frame: 30 },
  { level: 1, pixels: 900_000, shadow: 1024, rich: false, antialias: true, frame: 12.4 },
  { level: 2, pixels: 1_500_000, shadow: 1024, rich: true, antialias: true, frame: 12.4 },
];
const KEY = "keyko-graphics-1";

const read = () => { try { const v = localStorage.getItem(KEY); return v && /^[012]$/.test(v) ? Number(v) : null; } catch { return null; } };
const write = (v: number) => { try { localStorage.setItem(KEY, String(v)); } catch { /* private mode */ } };

/** Milliseconds this graphics chip needs for a fixed amount of shading. */
export function probe(): number {
  const cv = document.createElement("canvas"); cv.width = cv.height = 512;
  const gl = cv.getContext("webgl2", { antialias: false, powerPreference: "high-performance" });
  if (!gl) return Infinity;
  const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, "#version 300 es\nvoid main(){vec2 v=vec2(gl_VertexID&1,gl_VertexID>>1)*4.-1.;gl_Position=vec4(v,0.,1.);}"));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, "#version 300 es\nprecision highp float;out vec4 o;void main(){vec3 a=vec3(gl_FragCoord.xy/512.,.3);for(int i=0;i<48;i++){a=normalize(a.yzx*1.7+vec3(.3,.1,.7))+pow(abs(a),vec3(1.3))*.2;}o=vec4(a,1.);}"));
  gl.linkProgram(p); gl.useProgram(p);
  const px = new Uint8Array(4), draw = (n: number) => { const t = performance.now(); for (let i = 0; i < n; i++) gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return performance.now() - t; };
  draw(1);
  let best = Infinity;
  // The best of a few: chips need a moment to leave their idle speed.
  for (let i = 0, end = performance.now() + 60; i < 6 && (i < 2 || performance.now() < end); i++) best = Math.min(best, draw(4));
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return best;
}

let current: Quality | null = null;
export function quality(): Quality {
  if (current) return current;
  let level = read();
  if (level == null) {
    const ms = probe(), phone = matchMedia("(pointer: coarse)").matches, memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
    level = ms < 6 ? 2 : ms < 16 ? 1 : 0;
    if (phone || memory <= 4 || (navigator.hardwareConcurrency || 8) <= 4) level = Math.min(level, 1);
    write(level);
  }
  return (current = LEVELS[level]!);
}
/** Fights ran too slowly at this level: start one lower next time. */
export function tooSlow() { const l = quality().level; if (l > 0) write(l - 1); }
