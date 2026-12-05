import { useEffect, useState } from "react";
import { sfxClang } from "../lib/sfx";
import { SEARCH_MS } from "../net/matchmaking";
import { SoundMixer } from "../components/ui";

const TIPS = [
  "Clean words build combos. A wrong key resets yours.",
  "Every 10th clean word in a row is a flying special kick.",
  "Longer words hit harder. Don't fear the big ones.",
  "Misspell a word and you'll trip over your own feet (−3 HP).",
  "Accuracy beats panic. Slow is smooth, smooth is fast.",
  "K.O. wins earn 6 bonus trophies.",
];

function Sword({ side }: { side: "l" | "r" }) {
  const tf = side === "l" ? "translate(75 265) rotate(47)" : "translate(345 265) rotate(-47)";
  const accent = side === "l" ? "#e63946" : "#1d4ed8";
  return (
    <g className={side === "l" ? "a-sword-l" : "a-sword-r"} style={{ transformBox: "view-box" }}>
      <g transform={tf} stroke="#1b1b1f" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round">
        {/* blade */}
        <path d="M-10 -62 L10 -62 L9 -300 L0 -330 L-9 -300 Z" fill="#fffdf7" />
        <path d="M0 -70 L0 -292" fill="none" strokeWidth="2" opacity=".55" />
        <path d="M5 -120 L5 -160 M-5 -200 L-5 -240" fill="none" strokeWidth="1.5" opacity=".35" />
        {/* guard */}
        <path d="M-36 -52 Q0 -66 36 -52 L34 -62 Q0 -76 -34 -62 Z" fill={accent} />
        {/* grip */}
        <rect x="-7" y="-52" width="14" height="46" rx="4" fill="#8a6d3b" />
        <path d="M-7 -44 L7 -38 M-7 -32 L7 -26 M-7 -20 L7 -14" fill="none" strokeWidth="2" />
        <circle cx="0" cy="2" r="9" fill={accent} />
      </g>
    </g>
  );
}

export function SwordsLoader() {
  return (
    <div className="a-swords" aria-hidden>
      <svg viewBox="0 0 420 300">
        <Sword side="l" />
        <Sword side="r" />
        <g className="a-spark" style={{ transformBox: "view-box", transformOrigin: "50% 46.5%" }}>
          <path
            d="M210 92 L219 124 L250 110 L230 136 L262 146 L228 152 L240 182 L212 160 L196 190 L194 158 L162 168 L186 144 L158 126 L192 128 Z"
            fill="#ffe45c" stroke="#1b1b1f" strokeWidth="3.5" strokeLinejoin="round"
          />
          <text x="210" y="148" textAnchor="middle" fontFamily="Permanent Marker, cursive" fontSize="20" fill="#e63946">CLANG!</text>
        </g>
      </svg>
    </div>
  );
}

/** Share panel for a private duel: the invite link, copy and share. */
function DuelInvite({ code }: { code: string }) {
  const link = `${location.origin}/?duel=${code}`;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); window.setTimeout(() => setCopied(false), 2000); }
    catch { (document.getElementById("duel-link") as HTMLInputElement | null)?.select(); }
  };
  const canShare = typeof navigator.share === "function";
  return (
    <div className="a-card mt-6 w-full max-w-lg p-5 text-left">
      <div className="a-display text-xl">Send this link to your friend</div>
      <p className="a-muted">The bout starts as soon as they open it and accept. Code <b className="a-mono">{code}</b></p>
      <div className="mt-3 flex gap-2 flex-wrap">
        <input id="duel-link" className="a-input !text-base flex-1 min-w-0" readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" />
        <button type="button" className="a-btn a-btn-sm a-btn-hl" onClick={copy}>{copied ? "Copied!" : "Copy link"}</button>
        {canShare && (
          <button type="button" className="a-btn a-btn-sm" onClick={() => navigator.share({ title: "Typecheck Arena duel", text: "I challenge you to a typing fight!", url: link }).catch(() => {})}>
            Share
          </button>
        )}
      </div>
    </div>
  );
}

export function Searching({ ranked, duel, status, cpuAt, arenaName, onCancel, onSkip }: {
  ranked: boolean;
  /** Private duel code while waiting for an invited friend. */
  duel?: string;
  status: string;
  /** performance.now() time a CPU steps in, once queued for a real player. */
  cpuAt: number | null;
  arenaName: string;
  onCancel: () => void;
  onSkip: () => void;
}) {
  const [elapsed, setElapsed] = useState(0);
  const [now, setNow] = useState(() => performance.now());
  const [tip, setTip] = useState(() => Math.floor(Math.random() * TIPS.length));

  useEffect(() => {
    const t0 = performance.now();
    const tick = window.setInterval(() => { const n = performance.now(); setNow(n); setElapsed(Math.floor((n - t0) / 1000)); }, 250);
    const tips = window.setInterval(() => setTip((i) => (i + 1) % TIPS.length), 3800);
    // Keep the CLANG sound in step with the CSS swing (impact at 38% of 1.3s).
    let clang = 0;
    const first = window.setTimeout(() => {
      sfxClang();
      clang = window.setInterval(sfxClang, 1300);
    }, 494);
    return () => { window.clearInterval(tick); window.clearInterval(tips); window.clearTimeout(first); window.clearInterval(clang); };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-5 text-center a-enter relative">
      <div className="absolute top-4 right-4 z-20"><SoundMixer /></div>
      <SwordsLoader />
      <h1 className="a-display text-4xl md:text-5xl mt-4">
        <span className="a-dots">{duel ? "Waiting for your friend" : ranked ? "Searching for an opponent" : "Setting up the ring"}</span>
      </h1>
      <p className="text-xl a-muted mt-3 min-h-[1.8em]" aria-live="polite">{status}</p>
      {(ranked || duel) && <p className="a-display text-2xl mt-1">{elapsed}s</p>}
      {duel && <DuelInvite code={duel} />}
      {ranked && cpuAt != null && (
        <div className="mt-4 w-full max-w-sm">
          <p className="a-muted text-lg">
            Looking for a real player… if nobody shows up, a <b>{arenaName}</b> CPU
            steps in in <b>{Math.max(0, Math.ceil((cpuAt - now) / 1000))}s</b>.
          </p>
          <div className="a-progress mt-2" aria-hidden>
            <div style={{ width: `${Math.min(100, Math.max(0, 100 - ((cpuAt - now) / SEARCH_MS) * 100))}%` }} />
          </div>
          <button type="button" className="a-btn a-btn-sm a-btn-hl mt-4" onClick={onSkip}>🤖 Fight a CPU now</button>
        </div>
      )}
      <div className="a-sticky max-w-md mt-8 px-5 py-4 a-tilt-r">
        <div className="a-display text-lg">Coach's tip</div>
        <p key={tip} className="text-lg a-enter">{TIPS[tip]}</p>
      </div>
      <button type="button" className="a-btn a-btn-sm mt-10" onClick={onCancel}>✕ Cancel (Esc)</button>
    </div>
  );
}
