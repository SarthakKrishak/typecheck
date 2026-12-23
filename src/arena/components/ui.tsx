import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { arenaFor, nextArena, type Sport } from "../game/rules";
import { DEFAULT_AUDIO, useArenaStore, type AudioChannel, type Career } from "../store/useArenaStore";
import { previewChannel } from "../lib/sfx";

export function Logo({ onClick, size = "md" }: { onClick?: () => void; size?: "md" | "lg" }) {
  const cls = size === "lg" ? "text-3xl" : "text-2xl";
  const body = (
    <span className={`a-display ${cls} inline-flex items-center gap-2.5 select-none`}>
      <BrandMark className="w-9 h-9 shrink-0" />
      <span>
        KEY<span className="text-[var(--red-text)]">KO</span>
      </span>
    </span>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className="bg-transparent border-0 p-0" aria-label="KeyKO home">
      {body}
    </button>
  ) : body;
}

export function HpBar({ hp, color, dir, max = 100 }: { hp: number; color: string; dir: "ltr" | "rtl"; max?: number }) {
  const pct = Math.max(0, Math.min(100, (hp / max) * 100));
  return (
    <div
      className={`a-hp ${dir} ${pct < 25 && pct > 0 ? "low" : ""}`}
      role="meter"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.round(hp)}
      aria-label="health"
    >
      <div className="ghost" style={{ width: `${pct}%` }} />
      <div className="fill" style={{ width: `${pct}%`, backgroundColor: color }} />
    </div>
  );
}

export function Stat({ value, label, accent }: { value: ReactNode; label: string; accent?: string }) {
  return (
    <div className="text-center">
      <div className="a-stat-num" style={accent ? { color: accent } : undefined}>{value}</div>
      <div className="a-stat-label">{label}</div>
    </div>
  );
}

export function ArenaBadge({ trophies, className = "" }: { trophies: number; className?: string }) {
  const a = arenaFor(trophies);
  return (
    <span className={`a-badge ${className}`} title={a.blurb}>
      <TrophyIcon className="w-4 h-4" /> {a.name} · {trophies}
    </span>
  );
}

export function ArenaProgress({ trophies }: { trophies: number }) {
  const a = arenaFor(trophies);
  const n = nextArena(trophies);
  const pct = n ? ((trophies - a.min) / (n.min - a.min)) * 100 : 100;
  return (
    <div>
      <div className="flex justify-between gap-3 text-[0.95rem] mb-2">
        <span className="a-display">{a.name}</span>
        <span className="a-muted">{n ? `${n.min - trophies} trophies to ${n.name}` : "Top of the ladder!"}</span>
      </div>
      <div className="a-progress"><div style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

export function CareerGrid({ career }: { career: Career }) {
  const rate = career.played ? Math.round((career.wins / career.played) * 100) : 0;
  return (
    <div className="grid grid-cols-4 gap-2">
      <Stat value={career.played} label="matches" />
      <Stat value={career.wins} label="wins" accent="var(--green)" />
      <Stat value={`${rate}%`} label="win rate" />
      <Stat value={career.bestWpm || "—"} label="best wpm" />
    </div>
  );
}

/* ── Icons ──────────────────────────────────────────────────── */

const line = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/**
 * The brand mark: a keycap with crossed swords (type → fight). Same artwork as
 * public/favicon.svg and every app icon rendered from it; keep them in sync.
 */
export function BrandMark({ className }: { className?: string }) {
  const sword = (rot: number, fill: string, halo: boolean) => (
    <g transform={`translate(29.5 27) rotate(${rot})`}>
      {halo && <path d={BLADE} fill="#fbf7ee" stroke="#fbf7ee" strokeWidth="6" strokeLinejoin="round" />}
      <path d={BLADE} fill={fill} stroke="#1b1b1f" strokeWidth="1.6" strokeLinejoin="round" />
      <rect x="-8" y="11" width="16" height="4.4" rx="2.2" fill="#1b1b1f" />
      <rect x="-2" y="15" width="4" height="6.5" fill="#1b1b1f" />
      <circle cy="23.6" r="3" fill="#ffe45c" stroke="#1b1b1f" strokeWidth="1.8" />
    </g>
  );
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden>
      <rect x="7" y="8" width="54" height="53" rx="13" fill="#1b1b1f" />
      <rect x="3" y="3" width="53" height="53" rx="13" fill="#fbf7ee" stroke="#1b1b1f" strokeWidth="4" />
      <path d={SPARK} fill="#ffe45c" stroke="#1b1b1f" strokeWidth="1.4" strokeLinejoin="round" />
      {sword(-45, "#1b1b1f", false)}
      {sword(45, "#e63946", true)}
    </svg>
  );
}
const BLADE = "M0-23L3-18V11H-3V-18Z";
const SPARK = "M29.5 12.5L32 21L39.8 16.7L35.5 24.5L44 27L35.5 29.5L39.8 37.3L32 33L29.5 41.5L27 33L19.2 37.3L23.5 29.5L15 27L23.5 24.5L19.2 16.7L27 21Z";

export function TrophyIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} style={{ color: "var(--gold)" }} aria-hidden>
      <path {...line} fill="currentColor" fillOpacity="0.25" d="M7 4h10v5.5a5 5 0 0 1-10 0Z" />
      <path {...line} d="M7 6H4c0 3 1.2 4.6 3.4 4.8M17 6h3c0 3-1.2 4.6-3.4 4.8M12 14.5V18M8.5 20h7M10 18h4" />
    </svg>
  );
}

const SPORT_PATHS: Record<Sport, string> = {
  boxing: "M6 11c0-4 3-6.5 7-6.5s6 2.4 6 5.6c0 2-.6 3.4-1.4 4.9H8.4c-.3-1-.9-1.6-1.5-2.1C6.3 12.4 6 11.8 6 11ZM8.4 15v4.5h9.200V15M10 9.5c1.6-.6 3.2-.4 4.3.6",
  kungfu: "M3 9.500h18v3.600H3ZM11 13.100 8.200 20.500M13 13.100l3 7.400M10.200 9.5c0-2 3.600-2 3.600 0",
  fencing: "M20 4 8.500 15.500M5.800 13.2c-.6 2.300 2.700 5.600 5 5M8.500 15.500 4 20",
  archery: "M8 3c7 3.500 7 14.500 0 18M8 3v18M4 12h16M17 9.200 20 12l-3 2.800",
};
export function SportIcon({ sport, className }: { sport: Sport; className?: string }) {
  return <svg viewBox="0 0 24 24" className={className} aria-hidden><path {...line} d={SPORT_PATHS[sport]} /></svg>;
}

const MIX_ROWS: { id: AudioChannel; label: string; hint: string }[] = [
  { id: "hits", label: "Fight hits", hint: "blows, blades, bowstrings" },
  { id: "crowd", label: "Crowd", hint: "chatter, cheers, applause" },
  { id: "bell", label: "Bell and drums", hint: "ring bell, countdown, entrances" },
];

function SpeakerIcon({ off, className }: { off: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path {...line} d="M4 9H8L13 5V19L8 15H4Z" />
      <path {...line} d={off ? "M16 9.5 21 14.5M21 9.5 16 14.5" : "M16 9C17.5 10.5 17.5 13.5 16 15M18.5 6.5C21.5 9.5 21.5 14.5 18.5 17.5"} />
    </svg>
  );
}

/** Sound mixer: master + per-channel volume and mute, each with a test button. */
export function SoundMixer({ align = "right", up = false }: { align?: "left" | "right"; up?: boolean }) {
  const audio = useArenaStore((s) => s.audio);
  const setAudio = useArenaStore((s) => s.setAudio);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const allOff = audio.mute.master || audio.master === 0;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  return (
    <div ref={wrap} className="relative inline-flex items-center gap-2">
      <button
        type="button"
        className="a-btn a-btn-sm a-btn-ghost !px-2.5"
        onClick={() => setAudio({ mute: { master: !audio.mute.master } })}
        aria-pressed={audio.mute.master}
        aria-label={audio.mute.master ? "Unmute all sound" : "Mute all sound"}
        title={audio.mute.master ? "Unmute all" : "Mute all"}
      >
        <SpeakerIcon off={allOff} className="w-5 h-5" />
      </button>
      <button
        type="button"
        className={`a-btn a-btn-sm a-btn-ghost ${up ? "max-sm:!hidden" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        Sound
      </button>
      {open && (
        <div className={`absolute z-50 shadow-2xl ${up ? "bottom-[calc(100%+10px)]" : "top-[calc(100%+10px)]"} ${align === "right" ? "right-0" : "left-0"}`}>
        <div
          role="dialog"
          aria-label="Sound mixer"
          className="a-card a-enter w-[min(340px,90vw)] p-4 text-left"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="a-display text-xl">Sound mixer</span>
            <button type="button" className="a-chip !min-h-0 !py-0.5 !text-sm" onClick={() => setAudio({ ...DEFAULT_AUDIO })}>Reset</button>
          </div>
          <MixRow
            label="Master"
            hint="everything"
            value={audio.master}
            muted={audio.mute.master}
            onValue={(v) => setAudio({ master: v })}
            onMute={() => setAudio({ mute: { master: !audio.mute.master } })}
            strong
          />
          <hr className="a-divider !my-3" />
          {MIX_ROWS.map((r) => (
            <MixRow
              key={r.id}
              label={r.label}
              hint={r.hint}
              value={audio[r.id]}
              muted={audio.mute[r.id]}
              disabled={audio.mute.master}
              onValue={(v) => setAudio({ [r.id]: v })}
              onMute={() => setAudio({ mute: { [r.id]: !audio.mute[r.id] } })}
              onTest={() => previewChannel(r.id)}
            />
          ))}
        </div>
        </div>
      )}
    </div>
  );
}

function MixRow({ label, hint, value, muted, disabled, strong, onValue, onMute, onTest }: {
  label: string; hint: string; value: number; muted: boolean; disabled?: boolean; strong?: boolean;
  onValue: (v: number) => void; onMute: () => void; onTest?: () => void;
}) {
  const id = useId();
  return (
    <div className={`mt-3 ${disabled ? "opacity-50" : ""}`}>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className={strong ? "a-display text-base" : "text-base leading-none"}>
          {label} <span className="a-muted text-sm">· {hint}</span>
        </label>
        <span className="a-mono text-sm">{muted ? "muted" : `${Math.round(value * 100)}%`}</span>
      </div>
      <div className="flex items-center gap-2 mt-1">
        <button
          type="button"
          className="a-chip !min-h-0 !p-1 shrink-0"
          aria-pressed={muted}
          aria-label={`${muted ? "Unmute" : "Mute"} ${label}`}
          onClick={onMute}
        >
          <SpeakerIcon off={muted} className="w-5 h-5" />
        </button>
        <input
          id={id}
          type="range"
          className="a-range flex-1"
          min={0}
          max={100}
          step={1}
          value={Math.round(value * 100)}
          disabled={disabled || muted}
          onChange={(e) => onValue(Number(e.target.value) / 100)}
          onPointerUp={onTest}
          onKeyUp={(e) => { if (e.key.startsWith("Arrow")) onTest?.(); }}
        />
        {onTest && (
          <button type="button" className="a-chip !min-h-0 !py-0.5 !px-2 !text-sm shrink-0" onClick={onTest} disabled={disabled || muted} aria-label={`Test ${label}`}>
            Test
          </button>
        )}
      </div>
    </div>
  );
}

export function CreatorCredit({ className = "" }: { className?: string }) {
  return (
    <span className={className}>
      Created by <b>Sarthak Krishak</b> ·{" "}
      <a className="a-link" href="https://github.com/Sarthakkrishak" target="_blank" rel="noreferrer">github.com/Sarthakkrishak</a>
    </span>
  );
}
