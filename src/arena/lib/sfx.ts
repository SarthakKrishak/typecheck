import { useArenaStore, type AudioChannel, type AudioSettings } from "../store/useArenaStore";

/* ═══════════════════════════════════════════════════════════════════
   Arena audio engine. No sample files: everything is synthesized, but
   modelled on the real thing rather than beeps:
   • punches   = pitch-dropping body thump + leather slap + brown-noise mass
   • bell      = inharmonic bell partials in detuned pairs (beating shimmer)
   • crowd     = ~40 formant-filtered "voices" babbling at speech rhythm,
                 plus procedural applause and whistles, pre-rendered once
                 offline and looped.
   Signal flow:  sound → channel (hits | crowd | bell) → master → limiter
                 every channel also feeds a shared arena reverb.
   ═══════════════════════════════════════════════════════════════════ */

type Graph = {
  master: GainNode;
  ch: Record<AudioChannel, GainNode>;
};

let ctx: AudioContext | null = null;
let graph: Graph | null = null;
const bufs: Partial<Record<"white" | "pink" | "brown", AudioBuffer>> = {};

const CHANNELS: AudioChannel[] = ["hits", "crowd", "bell"];
const REVERB_SEND: Record<AudioChannel, number> = { hits: 0.16, crowd: 0.3, bell: 0.28 };

function settings(): AudioSettings {
  return useArenaStore.getState().audio;
}

/** Slider position → amplitude (squared feels linear to the ear). */
const curve = (v: number) => Math.max(0, Math.min(1, v)) ** 2;

function channelLevel(s: AudioSettings, ch: AudioChannel) {
  return s.mute[ch] ? 0 : curve(s[ch]);
}
function masterLevel(s: AudioSettings) {
  return s.mute.master ? 0 : curve(s.master) * 0.9;
}

function applySettings(s: AudioSettings) {
  if (!ctx || !graph) return;
  const t = ctx.currentTime;
  graph.master.gain.setTargetAtTime(masterLevel(s), t, 0.04);
  for (const ch of CHANNELS) graph.ch[ch].gain.setTargetAtTime(channelLevel(s, ch), t, 0.04);
  if (ambWanted && !amb && audible("crowd")) void startAmbience();
}

useArenaStore.subscribe((st, prev) => {
  if (st.audio !== prev.audio) applySettings(st.audio);
});

function audible(ch: AudioChannel) {
  const s = settings();
  return masterLevel(s) > 0 && channelLevel(s, ch) > 0;
}

/** AudioContext + mixer graph, created lazily (needs a user gesture first). */
function ac(): AudioContext | null {
  try {
    if (!ctx) {
      const C = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctx = new C({ latencyHint: "interactive" });
      const c = ctx;
      const limiter = c.createDynamicsCompressor();
      limiter.threshold.value = -16;
      limiter.knee.value = 10;
      limiter.ratio.value = 6;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.2;
      const master = c.createGain();
      master.connect(limiter).connect(c.destination);
      const verb = c.createConvolver();
      verb.buffer = impulse(c, 2.3, 2.8);
      const verbOut = c.createGain();
      verbOut.gain.value = 0.9;
      verb.connect(verbOut).connect(master);
      const ch = {} as Record<AudioChannel, GainNode>;
      for (const name of CHANNELS) {
        const g = c.createGain();
        g.connect(master);
        const send = c.createGain();
        send.gain.value = REVERB_SEND[name];
        g.connect(send).connect(verb);
        ch[name] = g;
      }
      graph = { master, ch };
      applySettings(settings());
    }
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

/** Ready to play on a channel? Returns null when muted (saves CPU). */
function ready(ch: AudioChannel): { c: AudioContext; out: GainNode } | null {
  if (!audible(ch)) return null;
  const c = ac();
  if (!c || !graph) return null;
  return { c, out: graph.ch[ch] };
}

/* ── Noise & reverb ─────────────────────────────────────────────── */

function makeNoise(c: BaseAudioContext, color: "white" | "pink" | "brown", seconds = 2): AudioBuffer {
  const len = Math.floor(c.sampleRate * seconds);
  const b = c.createBuffer(1, len, c.sampleRate);
  const d = b.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    if (color === "white") d[i] = w;
    else if (color === "pink") {
      // Paul Kellet's refined pink filter
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    } else {
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.5;
    }
  }
  return b;
}

function noise(c: AudioContext, color: "white" | "pink" | "brown") {
  return (bufs[color] ??= makeNoise(c, color));
}

/** Arena-sized impulse response: early reflections + darkening tail. */
function impulse(c: BaseAudioContext, seconds: number, decay: number): AudioBuffer {
  const len = Math.floor(c.sampleRate * seconds);
  const b = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const n = (Math.random() * 2 - 1) * Math.pow(1 - t, decay);
      const alpha = 1 - 0.86 * Math.min(1, t * 1.6); // highs die first
      lp += (n - lp) * alpha;
      d[i] = lp * 0.6;
    }
    // A few discrete early reflections off the stands.
    for (const ms of [11, 19, 27, 41, 58]) {
      const i = Math.floor((ms + ch * 3) / 1000 * c.sampleRate);
      if (i < len) d[i] += (Math.random() < 0.5 ? -1 : 1) * 0.35 * (1 - ms / 90);
    }
  }
  return b;
}

/* ── Small building blocks ──────────────────────────────────────── */

/** Exponential-decay envelope: quick ramp to peak, natural tail. */
function env(p: AudioParam, t: number, peak: number, attack: number, decay: number) {
  p.setValueAtTime(0.0001, t);
  p.linearRampToValueAtTime(peak, t + attack);
  p.setTargetAtTime(0, t + attack, decay / 3);
}

function burst(
  c: AudioContext, out: AudioNode, t: number,
  o: { color: "white" | "pink" | "brown"; type: BiquadFilterType; freq: number; q?: number; peak: number; attack?: number; decay: number; sweepTo?: number; pan?: number },
) {
  const s = c.createBufferSource();
  s.buffer = noise(c, o.color);
  const f = c.createBiquadFilter();
  f.type = o.type;
  f.frequency.setValueAtTime(o.freq, t);
  if (o.sweepTo) f.frequency.exponentialRampToValueAtTime(o.sweepTo, t + o.decay);
  f.Q.value = o.q ?? 0.7;
  const g = c.createGain();
  env(g.gain, t, o.peak, o.attack ?? 0.001, o.decay);
  let node: AudioNode = s.connect(f).connect(g);
  if (o.pan) {
    const p = c.createStereoPanner();
    p.pan.value = o.pan;
    node = node.connect(p);
  }
  node.connect(out);
  s.start(t, Math.random() * 1.5);
  s.stop(t + (o.attack ?? 0) + o.decay * 3 + 0.05);
}

function tone(
  c: AudioContext, out: AudioNode, t: number,
  o: { freq: number; to?: number; glide?: number; type?: OscillatorType; peak: number; attack?: number; decay: number },
) {
  const osc = c.createOscillator();
  osc.type = o.type ?? "sine";
  osc.frequency.setValueAtTime(o.freq, t);
  if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + (o.glide ?? o.decay));
  const g = c.createGain();
  env(g.gain, t, o.peak, o.attack ?? 0.002, o.decay);
  osc.connect(g).connect(out);
  osc.start(t);
  osc.stop(t + (o.attack ?? 0) + o.decay * 3 + 0.05);
}

const vary = (n: number, amt = 0.12) => n * (1 - amt + Math.random() * amt * 2);

/* ── Fight sounds (channel: hits) ───────────────────────────────── */

export type PunchWeight = "light" | "heavy" | "special";

/** A glove landing: body thump + leather slap + fleshy mass. */
export function sfxPunch(weight: PunchWeight = "light") {
  const r = ready("hits"); if (!r) return;
  const { c, out } = r;
  const t = c.currentTime + 0.004;
  const heavy = weight !== "light";
  const k = weight === "special" ? 1.25 : heavy ? 1 : 0.7;
  const pan = (Math.random() - 0.5) * 0.3;
  // Low-end thump (chest cavity)
  const f0 = vary(weight === "special" ? 92 : heavy ? 108 : 128);
  tone(c, out, t, { freq: f0, to: f0 * 0.42, glide: heavy ? 0.14 : 0.08, peak: 0.55 * k, decay: heavy ? 0.16 : 0.09 });
  // Mass: brown noise through a low band
  burst(c, out, t, { color: "brown", type: "lowpass", freq: vary(heavy ? 420 : 520), q: 0.8, peak: 0.7 * k, decay: heavy ? 0.12 : 0.07, pan });
  // Leather slap transient
  burst(c, out, t, { color: "white", type: "bandpass", freq: vary(heavy ? 1700 : 2300), q: 0.9, peak: 0.32 * k, decay: 0.018, pan });
  // Crisp crack on top
  burst(c, out, t + 0.001, { color: "white", type: "highpass", freq: 4200, peak: 0.09 * k, decay: 0.012, pan });
  if (weight === "special") {
    tone(c, out, t, { freq: 62, to: 30, glide: 0.35, peak: 0.6, decay: 0.3 });
    burst(c, out, t + 0.02, { color: "pink", type: "lowpass", freq: 1100, peak: 0.22, attack: 0.01, decay: 0.32 });
  }
}

/** Fencing touch: blade tip contact + the electric scoring box tone. */
export function sfxTouch(heavy = false) {
  const r = ready("hits"); if (!r) return;
  const { c, out } = r;
  const t = c.currentTime + 0.003;
  // Light steel "tink": a few inharmonic partials, very short.
  for (const [ratio, amp, dec] of [[1, 0.22, 0.14], [2.71, 0.12, 0.09], [5.2, 0.06, 0.05]] as const) {
    tone(c, out, t, { freq: vary(2600, 0.04) * ratio, peak: amp, attack: 0.0008, decay: dec });
  }
  burst(c, out, t, { color: "white", type: "highpass", freq: 5000, peak: 0.12, decay: 0.006 });
  // Scoring box: a flat electronic tone, longer on a big hit.
  const box = c.createOscillator();
  box.type = "square";
  box.frequency.value = 1180;
  const lp = c.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 2400;
  const g = c.createGain();
  const len = heavy ? 0.55 : 0.32;
  g.gain.setValueAtTime(0.0001, t + 0.04);
  g.gain.linearRampToValueAtTime(0.045, t + 0.05);
  g.gain.setValueAtTime(0.045, t + 0.04 + len);
  g.gain.linearRampToValueAtTime(0.0001, t + 0.06 + len);
  box.connect(lp).connect(g).connect(out);
  box.start(t + 0.04);
  box.stop(t + 0.1 + len);
}

/** Archery release: a taut bowstring twang plus the fletching's "ffft". */
export function sfxBowRelease(heavy = false) {
  const r = ready("hits"); if (!r) return;
  const { c, out } = r;
  const t = c.currentTime + 0.002;
  const pan = (Math.random() - 0.5) * 0.4;
  // String: a plucked, pitch-dropping tone with a little body resonance.
  const f0 = vary(heavy ? 230 : 260, 0.06);
  tone(c, out, t, { freq: f0, to: f0 * 0.42, glide: 0.07, type: "triangle", peak: heavy ? 0.42 : 0.32, attack: 0.001, decay: 0.09 });
  tone(c, out, t, { freq: f0 * 2.01, to: f0 * 0.9, glide: 0.05, peak: 0.09, attack: 0.001, decay: 0.05 });
  // Limb "thock" as the bow returns
  burst(c, out, t, { color: "brown", type: "lowpass", freq: 600, peak: 0.25, decay: 0.03, pan });
  // Fletching hiss leaving the bow
  burst(c, out, t + 0.01, { color: "white", type: "highpass", freq: 3800, sweepTo: 6500, peak: 0.12, attack: 0.004, decay: 0.07, pan });
}

/** Archery impact: the arrow thuds home; big hits add a bright target chime. */
export function sfxArrowHit(weight: PunchWeight = "light") {
  const r = ready("hits"); if (!r) return;
  const { c, out } = r;
  const t = c.currentTime + 0.003;
  const k = weight === "special" ? 1.2 : weight === "heavy" ? 1 : 0.75;
  // Thunk: a dull, damped body thump with a woody knock
  tone(c, out, t, { freq: vary(150), to: 70, glide: 0.06, peak: 0.45 * k, decay: 0.07 });
  burst(c, out, t, { color: "brown", type: "lowpass", freq: vary(480), peak: 0.55 * k, decay: 0.06 });
  burst(c, out, t, { color: "white", type: "bandpass", freq: vary(1400), q: 2.2, peak: 0.16 * k, decay: 0.02 });
  // Shaft quiver after it sticks
  tone(c, out, t + 0.02, { freq: vary(95, 0.05), peak: 0.05 * k, attack: 0.004, decay: 0.16 });
  if (weight !== "light") {
    // Target chime: two bright, slightly detuned partials
    for (const [fr, amp] of [[1760, 0.07], [2637, 0.045], [3520, 0.02]] as const) {
      tone(c, out, t + 0.015, { freq: fr * (weight === "special" ? 1.12 : 1), peak: amp * k, attack: 0.002, decay: weight === "special" ? 0.4 : 0.22 });
    }
  }
}

/** Air moving past a fast limb. */
export function sfxWhoosh() {
  const r = ready("hits"); if (!r) return;
  const { c, out } = r;
  const t = c.currentTime + 0.002;
  const s = c.createBufferSource();
  s.buffer = noise(c, "pink");
  const f = c.createBiquadFilter();
  f.type = "bandpass";
  f.Q.value = 1.1;
  const peakF = vary(1500, 0.25);
  f.frequency.setValueAtTime(380, t);
  f.frequency.exponentialRampToValueAtTime(peakF, t + 0.085);
  f.frequency.exponentialRampToValueAtTime(600, t + 0.2);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(vary(0.12, 0.2), t + 0.08);
  g.gain.setTargetAtTime(0, t + 0.09, 0.045);
  const p = c.createStereoPanner();
  p.pan.setValueAtTime(-0.35, t);
  p.pan.linearRampToValueAtTime(0.35, t + 0.2);
  s.connect(f).connect(g).connect(p).connect(out);
  s.start(t, Math.random());
  s.stop(t + 0.35);
}

/** Tripping over your own feet: two shoe scuffs and a stagger. */
export function sfxStumble() {
  const r = ready("hits"); if (!r) return;
  const { c, out } = r;
  const t = c.currentTime + 0.003;
  burst(c, out, t, { color: "pink", type: "bandpass", freq: 2600, sweepTo: 1300, q: 0.9, peak: 0.2, attack: 0.008, decay: 0.07, pan: -0.1 });
  burst(c, out, t + 0.13, { color: "pink", type: "bandpass", freq: 2200, sweepTo: 1100, q: 0.9, peak: 0.16, attack: 0.01, decay: 0.08, pan: 0.1 });
  burst(c, out, t + 0.21, { color: "brown", type: "lowpass", freq: 260, peak: 0.35, decay: 0.1 });
  tone(c, out, t + 0.21, { freq: 78, to: 44, peak: 0.25, decay: 0.1 });
}

/** A body slamming onto the ring canvas, with rope and plank rattle. */
export function sfxKnockdown() {
  const r = ready("hits"); if (!r) return;
  const { c, out } = r;
  const t = c.currentTime + 0.003;
  burst(c, out, t, { color: "brown", type: "lowpass", freq: 180, peak: 1, attack: 0.003, decay: 0.32 });
  tone(c, out, t, { freq: 60, to: 27, glide: 0.3, peak: 0.8, decay: 0.28 });
  burst(c, out, t, { color: "white", type: "bandpass", freq: 900, q: 0.8, peak: 0.22, decay: 0.05 });
  // Ring planks / springs ringing
  const s = c.createBufferSource();
  s.buffer = noise(c, "white");
  const f = c.createBiquadFilter();
  f.type = "bandpass"; f.frequency.value = 310; f.Q.value = 7;
  const g = c.createGain();
  env(g.gain, t + 0.01, 0.14, 0.004, 0.6);
  const trem = c.createOscillator();
  trem.frequency.value = 17;
  const tg = c.createGain();
  tg.gain.value = 0.06;
  trem.connect(tg).connect(g.gain);
  s.connect(f).connect(g).connect(out);
  s.start(t); s.stop(t + 1.2); trem.start(t); trem.stop(t + 1.2);
  // Small bounce
  burst(c, out, t + 0.24, { color: "brown", type: "lowpass", freq: 220, peak: 0.4, decay: 0.12 });
}

/** A wrong key: a soft, dull tick, not a buzzer. */
export function sfxKeyMiss() {
  const r = ready("hits"); if (!r) return;
  const { c, out } = r;
  const t = c.currentTime + 0.002;
  burst(c, out, t, { color: "brown", type: "bandpass", freq: 650, q: 1.2, peak: 0.16, decay: 0.025 });
  tone(c, out, t, { freq: 210, to: 160, peak: 0.05, decay: 0.03 });
}

/* ── Bell, drums & swords (channel: bell) ───────────────────────── */

// Partial ratios / relative amps / decay (s) of a struck brass bell.
const BELL: [number, number, number][] = [
  [0.5, 0.32, 2.8], [1, 0.9, 2.2], [1.19, 0.3, 1.4], [1.5, 0.24, 1.1], [2.0, 0.48, 1.3],
  [2.51, 0.16, 0.8], [2.66, 0.2, 0.7], [3.01, 0.12, 0.55], [4.17, 0.09, 0.38], [5.43, 0.05, 0.26],
];

/** The ring bell: `times` strikes. */
export function sfxBell(times = 1, gap = 0.3) {
  const r = ready("bell"); if (!r) return;
  const { c, out } = r;
  const f0 = vary(780, 0.01);
  const bus = c.createGain();
  bus.gain.value = 0.16;
  bus.connect(out);
  for (let i = 0; i < times; i++) {
    const t = c.currentTime + 0.01 + i * gap;
    const strike = i === 0 ? 1 : 0.85;
    burst(c, bus, t, { color: "white", type: "bandpass", freq: 5200, q: 0.7, peak: 0.9 * strike, decay: 0.006 });
    for (const [ratio, amp, dec] of BELL) {
      for (const detune of [0, 0.6 + ratio * 0.7]) {
        tone(c, bus, t, { freq: f0 * ratio + detune, peak: amp * 0.55 * strike, attack: 0.0015, decay: dec });
      }
    }
  }
}

/** Low tom hit for the 3-2-1 countdown. */
export function sfxDrum(accent = false) {
  const r = ready("bell"); if (!r) return;
  const { c, out } = r;
  const t = c.currentTime + 0.003;
  const f = accent ? 118 : 132;
  tone(c, out, t, { freq: f, to: f * 0.66, glide: 0.18, peak: 0.42, decay: 0.32 });
  burst(c, out, t, { color: "brown", type: "lowpass", freq: 600, peak: 0.28, decay: 0.07 });
  burst(c, out, t, { color: "white", type: "bandpass", freq: 1700, q: 1, peak: 0.08, decay: 0.012 });
}

/** Two steel blades meeting. */
export function sfxClang() {
  const r = ready("bell"); if (!r) return;
  const { c, out } = r;
  const t = c.currentTime + 0.003;
  const bus = c.createGain();
  bus.gain.value = 0.1;
  bus.connect(out);
  const f0 = 1450 + Math.random() * 450;
  const ratios: [number, number, number][] = [[1, 0.5, 1.3], [1.47, 0.42, 1.05], [2.09, 0.32, 0.85], [2.56, 0.26, 0.65], [3.39, 0.18, 0.48], [4.17, 0.12, 0.34], [5.6, 0.08, 0.22]];
  for (const [ratio, amp, dec] of ratios) {
    const fr = f0 * vary(ratio, 0.02);
    tone(c, bus, t, { freq: fr, peak: amp, attack: 0.0008, decay: dec });
    tone(c, bus, t, { freq: fr + 3 + Math.random() * 4, peak: amp * 0.6, attack: 0.0008, decay: dec * 0.8 });
  }
  burst(c, bus, t, { color: "white", type: "highpass", freq: 4000, peak: 1.6, decay: 0.005 });
  // "Shing" of the edges scraping
  burst(c, bus, t + 0.005, { color: "white", type: "bandpass", freq: 7600, sweepTo: 3400, q: 2, peak: 0.35, attack: 0.02, decay: 0.12 });
}

/* ── Crowd (channel: crowd) ─────────────────────────────────────── */

type CrowdSet = { murmur: AudioBuffer; roar: AudioBuffer };
let crowdSet: Promise<CrowdSet | null> | null = null;

// Average formants (Hz) for a few vowels, adult male.
const VOWELS: [number, number, number][] = [
  [730, 1090, 2440], // a (father)
  [530, 1840, 2480], // e (bed)
  [270, 2290, 3010], // i (see)
  [570, 840, 2410],  // o (law)
  [300, 870, 2240],  // u (boot)
  [660, 1720, 2410], // æ (cat)
  [520, 1190, 2390], // ʌ (cup)
];
const SHOUT_VOWELS = [0, 3, 5, 6]; // aah, ohh, yeah, huh

/** Pre-render the crowd loops once (no user gesture needed for offline audio). */
export function warmCrowd() {
  if (!crowdSet) {
    crowdSet = (async () => {
      try {
        const [murmur, roar] = await Promise.all([renderCrowd("murmur"), renderCrowd("roar")]);
        return { murmur, roar };
      } catch {
        return null;
      }
    })();
  }
  return crowdSet;
}

async function renderCrowd(mode: "murmur" | "roar"): Promise<AudioBuffer> {
  const SR = 22050, DUR = 9, FADE = 1.5;
  const OAC = window.OfflineAudioContext || (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  const oc = new OAC(2, SR * DUR, SR);
  const roar = mode === "roar";

  // Glottal-ish source: harmonic series with a soft spectral tilt.
  const H = 48;
  const real = new Float32Array(H), imag = new Float32Array(H);
  for (let n = 1; n < H; n++) imag[n] = 1 / Math.pow(n, roar ? 1.15 : 1.35);
  const wave = oc.createPeriodicWave(real, imag);

  const mix = oc.createGain();
  const hp = oc.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 110;
  const lp = oc.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = roar ? 4200 : 2700;
  mix.connect(hp).connect(lp);
  lp.connect(oc.destination);
  const verb = oc.createConvolver();
  verb.buffer = impulse(oc, 2.4, 2.4);
  const wet = oc.createGain(); wet.gain.value = roar ? 0.55 : 0.7;
  lp.connect(verb).connect(wet).connect(oc.destination);

  const voices = roar ? 34 : 30;
  for (let v = 0; v < voices; v++) {
    const female = Math.random() < 0.42;
    const fs = female ? 1.17 : 1;
    const base = roar
      ? (female ? 290 + Math.random() * 130 : 170 + Math.random() * 90)
      : (female ? 185 + Math.random() * 70 : 98 + Math.random() * 45);
    const osc = oc.createOscillator();
    osc.setPeriodicWave(wave);
    // Intonation: a slow random walk around the speaker's base pitch.
    const steps = Math.ceil(DUR / 0.1) + 1;
    const curvePts = new Float32Array(steps);
    let p = 1;
    for (let i = 0; i < steps; i++) {
      p = Math.max(0.82, Math.min(1.28, p + (Math.random() - 0.5) * (roar ? 0.05 : 0.09)));
      curvePts[i] = base * p;
    }
    osc.frequency.setValueCurveAtTime(curvePts, 0, DUR);
    // Vocal jitter / vibrato
    const vib = oc.createOscillator();
    vib.frequency.value = 4.5 + Math.random() * 2.5;
    const vibG = oc.createGain(); vibG.gain.value = base * (roar ? 0.02 : 0.008);
    vib.connect(vibG).connect(osc.frequency);

    const amp = oc.createGain();
    amp.gain.value = 0;
    const formants = [0, 1, 2].map((i) => {
      const f = oc.createBiquadFilter();
      f.type = "bandpass";
      f.Q.value = [6, 10, 13][i]!;
      const g = oc.createGain();
      g.gain.value = [1, 0.55, 0.25][i]!;
      osc.connect(f).connect(g).connect(amp);
      return f;
    });
    const pan = oc.createStereoPanner();
    pan.pan.value = Math.random() * 1.8 - 0.9;
    const dist = 0.25 + Math.random() * 0.75;
    // Farther voices are duller.
    const air = oc.createBiquadFilter(); air.type = "lowpass"; air.frequency.value = 1400 + dist * 2600;
    amp.connect(air).connect(pan).connect(mix);
    const peak = (roar ? 0.07 : 0.085) * dist;

    const setVowel = (idx: number, t: number) => {
      const fm = VOWELS[idx]!;
      formants.forEach((f, i) => f.frequency.setTargetAtTime(fm[i]! * fs, t, 0.025));
    };
    let t = Math.random() * (roar ? 0.6 : 2);
    setVowel(0, 0);
    while (t < DUR) {
      if (roar) {
        // Sustained shouts: "yeaaah", "ohhh", "woo"
        const len = 0.5 + Math.random() * 1.9;
        setVowel(SHOUT_VOWELS[Math.floor(Math.random() * SHOUT_VOWELS.length)]!, t);
        amp.gain.setTargetAtTime(peak * (0.7 + Math.random() * 0.3), t, 0.07);
        if (Math.random() < 0.4) setVowel(Math.floor(Math.random() * VOWELS.length), t + len * 0.6);
        amp.gain.setTargetAtTime(0, t + len, 0.1);
        t += len + 0.12 + Math.random() * 0.5;
      } else {
        // Conversation: bursts of syllables, then a pause.
        const end = t + 0.8 + Math.random() * 2.4;
        while (t < end && t < DUR) {
          const syl = 0.11 + Math.random() * 0.17;
          setVowel(Math.floor(Math.random() * VOWELS.length), t);
          amp.gain.setTargetAtTime(peak * (0.55 + Math.random() * 0.45), t, 0.018);
          amp.gain.setTargetAtTime(peak * 0.12, t + syl * 0.72, 0.022);
          t += syl;
        }
        amp.gain.setTargetAtTime(0, t, 0.05);
        t += 0.25 + Math.random() * 1.7;
      }
    }
    osc.start(0); vib.start(0);
  }

  // Room tone: pink noise far below the voices.
  const bed = oc.createBufferSource();
  bed.buffer = makeNoise(oc, "pink", DUR);
  const bedF = oc.createBiquadFilter(); bedF.type = "lowpass"; bedF.frequency.value = roar ? 900 : 500;
  const bedG = oc.createGain(); bedG.gain.value = roar ? 0.05 : 0.03;
  bed.connect(bedF).connect(bedG).connect(mix);
  bed.start(0);

  // Whistles in the roar
  if (roar) {
    for (let i = 0; i < 5; i++) {
      const t0 = Math.random() * (DUR - 1.5);
      const o = oc.createOscillator();
      const f = 2300 + Math.random() * 900;
      o.frequency.setValueAtTime(f * 0.92, t0);
      o.frequency.linearRampToValueAtTime(f, t0 + 0.12);
      o.frequency.setValueAtTime(f, t0 + 0.5);
      o.frequency.linearRampToValueAtTime(f * (Math.random() < 0.5 ? 0.85 : 1.06), t0 + 0.8);
      const lfo = oc.createOscillator(); lfo.frequency.value = 6;
      const lg = oc.createGain(); lg.gain.value = 30;
      lfo.connect(lg).connect(o.frequency);
      const g = oc.createGain();
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.03, t0 + 0.05);
      g.gain.setValueAtTime(0.03, t0 + 0.7);
      g.gain.linearRampToValueAtTime(0, t0 + 0.85);
      const pn = oc.createStereoPanner(); pn.pan.value = Math.random() * 1.6 - 0.8;
      o.connect(g).connect(pn).connect(mix);
      o.start(t0); o.stop(t0 + 0.9); lfo.start(t0); lfo.stop(t0 + 0.9);
    }
  }

  const rendered = await oc.startRendering();
  await addApplause(rendered, roar ? 70 : 2.5, roar ? 0.75 : 0.5);
  return loopable(rendered, FADE);
}

/** Let the browser breathe: post-processing runs in small slices so it never janks a frame. */
const breathe = () => new Promise<void>((r) => setTimeout(r, 0));

/** Procedural applause: many short, band-limited hand claps (time-sliced). */
async function addApplause(b: AudioBuffer, perSecond: number, level: number) {
  const SR = b.sampleRate;
  const L = b.getChannelData(0), R = b.getChannelData(1);
  const total = Math.floor((b.length / SR) * perSecond);
  for (let k = 0; k < total; k++) {
    if (k % 24 === 23) await breathe();
    const start = Math.floor(Math.random() * (b.length - SR * 0.06));
    const amp = (0.03 + Math.random() * 0.13) * level;
    const tau = (0.003 + Math.random() * 0.009) * SR;
    const len = Math.floor(tau * 6);
    const pan = Math.random();
    const lpA = 0.35 + Math.random() * 0.45; // per-clap timbre
    let lp = 0, prev = 0, env = amp;
    const decay = Math.exp(-1 / tau); // per-sample envelope step (no exp() per sample)
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      lp += (w - lp) * lpA;
      const hpv = lp - prev; // crude high-pass → "papery" clap
      prev = lp;
      const s = hpv * env * (i < 20 ? i / 20 : 1);
      env *= decay;
      L[start + i] = (L[start + i] ?? 0) + s * (1 - pan);
      R[start + i] = (R[start + i] ?? 0) + s * pan;
    }
  }
}

/** Crossfade the tail into the head so the loop has no seam; normalise. */
function loopable(b: AudioBuffer, fade: number): AudioBuffer {
  const SR = b.sampleRate;
  const F = Math.floor(fade * SR);
  const n = b.length - F;
  const outB = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: SR });
  let peak = 0;
  for (let ch = 0; ch < 2; ch++) {
    const src = b.getChannelData(ch);
    const dst = outB.getChannelData(ch);
    for (let i = 0; i < n; i++) {
      if (i < F) {
        const k = i / F;
        dst[i] = src[i]! * Math.sqrt(k) + src[n + i]! * Math.sqrt(1 - k);
      } else dst[i] = src[i]!;
      peak = Math.max(peak, Math.abs(dst[i]!));
    }
  }
  const g = peak > 0 ? 0.8 / peak : 1;
  for (let ch = 0; ch < 2; ch++) {
    const d = outB.getChannelData(ch);
    for (let i = 0; i < n; i++) d[i]! *= g;
  }
  return outB;
}

/* Live ambience: murmur + roar loops, crossfaded by excitement. */
let amb: { murmur: GainNode; roar: GainNode; srcs: AudioBufferSourceNode[] } | null = null;
let ambWanted = false;
let ambStarting = false;
let roarBase = 0.05;

async function startAmbience() {
  if (amb || ambStarting) return;
  const r = ready("crowd"); if (!r) return;
  ambStarting = true;
  const set = await warmCrowd();
  ambStarting = false;
  if (!set || !ambWanted || amb || !graph) return;
  const { c, out } = r;
  const t = c.currentTime;
  const mk = (buf: AudioBuffer, target: number) => {
    const s = c.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.setTargetAtTime(target, t, 0.8);
    s.connect(g).connect(out);
    s.start(t, Math.random() * buf.duration);
    return { s, g };
  };
  const m = mk(set.murmur, 0.5);
  const ro = mk(set.roar, roarBase);
  amb = { murmur: m.g, roar: ro.g, srcs: [m.s, ro.s] };
}

/** Turn the crowd on (versus → fight) or off (leaving the arena). */
export function crowdAmbience(on: boolean) {
  ambWanted = on;
  if (on) { void startAmbience(); return; }
  if (!amb || !ctx) return;
  const a = amb;
  amb = null;
  const t = ctx.currentTime;
  for (const g of [a.murmur, a.roar]) {
    g.gain.cancelScheduledValues(t);
    g.gain.setTargetAtTime(0, t, 0.5);
  }
  a.srcs.forEach((s) => { try { s.stop(t + 2.5); } catch { /* already stopped */ } });
}

/** Excitement 0..1 → how loud the roar layer sits under the chatter. */
export function crowdLevel(excitement: number) {
  if (!amb || !ctx) return;
  roarBase = 0.05 + Math.pow(excitement, 1.5) * 0.55;
  const t = ctx.currentTime;
  amb.roar.gain.setTargetAtTime(roarBase, t, 0.35);
  amb.murmur.gain.setTargetAtTime(0.5 - excitement * 0.22, t, 0.5);
}

/** A crowd reaction: swell the roar now, settle back after. */
export function sfxCheer(intensity = 0.6) {
  const r = ready("crowd"); if (!r) return;
  const { c, out } = r;
  void warmCrowd().then((set) => {
    if (!set) return;
    const t = c.currentTime;
    if (amb) {
      amb.roar.gain.cancelScheduledValues(t);
      amb.roar.gain.setTargetAtTime(Math.min(1, roarBase + 0.25 + intensity * 0.55), t, 0.09);
      amb.roar.gain.setTargetAtTime(roarBase, t + 0.6 + intensity * 1.2, 0.7);
    }
    // A distinct burst layered on top (also works with no ambience running).
    const s = c.createBufferSource();
    s.buffer = set.roar;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.18 + intensity * 0.45, t + 0.14);
    g.gain.setTargetAtTime(0, t + 0.4 + intensity * 1.4, 0.55);
    s.connect(g).connect(out);
    const off = Math.random() * (set.roar.duration - 4);
    s.start(t, Math.max(0, off));
    s.stop(t + 5);
  });
}

/** Mixer "test" buttons. */
export function previewChannel(ch: AudioChannel) {
  if (ch === "hits") { sfxWhoosh(); window.setTimeout(() => sfxPunch("heavy"), 90); }
  else if (ch === "crowd") { void warmCrowd(); sfxCheer(0.7); }
  else sfxBell(1);
}
