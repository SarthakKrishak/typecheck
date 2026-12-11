import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { arenaFor, nextArena, type Sport } from "../game/rules";
import { DEFAULT_AUDIO, useArenaStore, type AudioChannel, type Career, type PublicStats } from "../store/useArenaStore";
import { previewChannel } from "../lib/sfx";

export function Logo({ onClick, size = "md" }: { onClick?: () => void; size?: "md" | "lg" }) {
  const cls = size === "lg" ? "text-3xl" : "text-2xl";
  const body = (
    <span className={`a-display ${cls} inline-flex items-center gap-2.5 select-none`}>
      <BrandMark className="w-9 h-9 -rotate-6 shrink-0" />
      <span>
        KEY<span className="text-[var(--red)]">KO</span>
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
    <span className={`a-badge ${className}`} style={{ background: `${a.accent}22`, borderColor: "var(--ink)" }} title={a.blurb}>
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
      <div className="flex justify-between text-[0.95rem] mb-1">
        <span className="a-display">{a.name}</span>
        <span className="a-muted">{n ? `${n.min - trophies} 🏆 to ${n.name}` : "Top of the ladder!"}</span>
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
      <Stat value={career.bestWpm || "—"} label="best wpm" accent="var(--red)" />
    </div>
  );
}

export function PublicStatsGrid({ stats }: { stats: PublicStats }) {
  const rate = stats.played ? Math.round((stats.wins / stats.played) * 100) : 0;
  return (
    <div className="grid grid-cols-3 gap-2">
      <Stat value={stats.played} label="matches" />
      <Stat value={stats.wins} label="wins" accent="var(--green)" />
      <Stat value={`${rate}%`} label="win rate" />
    </div>
  );
}

/* ── Doodle icons (hand-drawn-ish SVG) ──────────────────────── */

const ink = { fill: "none", stroke: "currentColor", strokeWidth: 2.4, strokeLinecap: "round", strokeLinejoin: "round" } as const;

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
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <path {...ink} d="M10 5 H22 V13 C22 17 19 20 16 20 C13 20 10 17 10 13 Z M10 8 H5 C5 12 7 14 10 14 M22 8 H27 C27 12 25 14 22 14 M16 20 V25 M11 27 H21" fill="#ffe45c" />
    </svg>
  );
}

export function FistIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden>
      <path {...ink} fill="#ffe45c" d="M12 18 C12 13 16 12 18 14 C18 10 23 9 25 13 C26 10 31 10 32 14 C33 11 38 12 38 17 L38 28 C38 35 33 40 26 40 L20 40 C15 40 12 36 12 31 Z" />
      <path {...ink} d="M18 14 L18 22 M25 13 L25 22 M32 14 L32 22 M12 24 C16 24 20 26 20 30" />
      <path {...ink} d="M4 20 L8 21 M3 28 L8 28 M5 36 L9 34" stroke="#e63946" />
    </svg>
  );
}

/** Boxing glove / kung fu belt / fencing épée / archery bow and arrow. */
export function SportIcon({ sport, className }: { sport: Sport; className?: string }) {
  if (sport === "archery") {
    return (
      <svg viewBox="0 0 48 48" className={className} aria-hidden>
        <path {...ink} d="M14 6 C30 12 30 36 14 42" stroke="#a0672f" strokeWidth={3.4} />
        <path {...ink} d="M14 6 L14 42" strokeWidth={1.4} />
        <path {...ink} d="M8 24 H40" />
        <path {...ink} fill="#6b7280" d="M40 24 L34 20 L34 28 Z" />
        <path {...ink} fill="#ea580c" d="M8 24 L4 19 L11 21 Z M8 24 L4 29 L11 27 Z" />
      </svg>
    );
  }
  if (sport === "boxing") {
    return (
      <svg viewBox="0 0 48 48" className={className} aria-hidden>
        <path {...ink} fill="#e63946" d="M12 20 C12 10 22 6 30 8 C38 10 40 18 38 26 L36 32 L16 32 Z" />
        <path {...ink} fill="#f4f1ea" d="M16 32 H36 V40 H16 Z" />
        <path {...ink} d="M12 20 C8 20 7 26 11 28 L16 28" />
      </svg>
    );
  }
  if (sport === "kungfu") {
    return (
      <svg viewBox="0 0 48 48" className={className} aria-hidden>
        <path {...ink} fill="#1b1b1f" d="M6 20 H42 V27 H6 Z" />
        <path {...ink} fill="#1b1b1f" d="M22 27 L16 42 L21 42 L25 30 M26 27 L30 42 L34 41 L28 27" />
        <path {...ink} d="M20 18 C20 14 28 14 28 18" stroke="#e63946" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden>
      <path {...ink} d="M10 40 L40 8" stroke="#64748b" />
      <path {...ink} fill="#e5e7eb" d="M12 31 C9 34 14 39 17 36 Z" />
      <path {...ink} d="M6 44 L11 39" strokeWidth={3.4} />
    </svg>
  );
}

export function BoltIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden>
      <path {...ink} fill="#ffe45c" d="M27 4 L10 27 L22 27 L18 44 L38 18 L25 18 Z" />
    </svg>
  );
}

export function BananaIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden>
      <path {...ink} fill="#ffe45c" d="M8 30 C16 40 34 40 42 24 C38 28 30 32 22 30 C16 29 12 26 10 22 Z" />
      <path {...ink} d="M10 22 L7 19 M42 24 L44 21" />
      <path {...ink} d="M16 12 L20 16 M24 8 L25 14 M32 10 L29 15" stroke="#e63946" />
    </svg>
  );
}

export function ClockIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden>
      <circle {...ink} cx="24" cy="26" r="16" fill="#fffdf7" />
      <path {...ink} d="M24 16 L24 26 L31 30 M18 6 H30 M24 6 V10" />
    </svg>
  );
}

export function LadderIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden>
      <path {...ink} d="M14 44 L18 4 M34 44 L30 4 M15 36 H33 M16 27 H32 M17 18 H31 M18 10 H30" />
      <path {...ink} d="M38 6 L41 12 L46 12 L42 16 L44 22 L38 18 L33 22 L35 16 L31 12 L36 12 Z" fill="#ffe45c" />
    </svg>
  );
}

export function HeartIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden>
      <path {...ink} fill="#ff8fa3" d="M24 40 C10 30 5 23 6 16 C7 9 15 6 20 11 L24 15 L28 11 C33 6 41 9 42 16 C43 23 38 30 24 40 Z" />
    </svg>
  );
}

const MIX_ROWS: { id: AudioChannel; label: string; hint: string }[] = [
  { id: "hits", label: "Fight hits", hint: "punches, whooshes, stumbles" },
  { id: "crowd", label: "Crowd", hint: "chatter, cheers, applause" },
  { id: "bell", label: "Bell & swords", hint: "ring bell, countdown, menu clangs" },
];

function SpeakerIcon({ off, className }: { off: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path {...ink} strokeWidth={2} fill="#fffdf7" d="M4 9 H8 L13 5 V19 L8 15 H4 Z" />
      {off
        ? <path {...ink} strokeWidth={2} d="M16 9 L21 14 M21 9 L16 14" stroke="#e63946" />
        : <path {...ink} strokeWidth={2} d="M16 9 C17.5 10.5 17.5 13.5 16 15 M18.5 6.5 C21.5 9.5 21.5 14.5 18.5 17.5" />}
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
        className="a-btn a-btn-sm a-btn-ghost"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        Sound ▾
      </button>
      {open && (
        <div className={`absolute z-50 ${up ? "bottom-[calc(100%+10px)]" : "top-[calc(100%+10px)]"} ${align === "right" ? "right-0" : "left-0"}`}>
        <div
          role="dialog"
          aria-label="Sound mixer"
          className="a-card a-enter w-[min(340px,90vw)] p-4 text-left"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="a-display text-xl">Sound mixer</span>
            <button type="button" className="a-chip !py-0.5 !text-sm" onClick={() => setAudio({ ...DEFAULT_AUDIO })}>reset</button>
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
          <hr className="a-divider my-2" />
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
        <label htmlFor={id} className={strong ? "a-display text-base" : "text-lg leading-none"}>
          {label} <span className="a-muted text-sm">· {hint}</span>
        </label>
        <span className="a-mono text-sm">{muted ? "muted" : `${Math.round(value * 100)}%`}</span>
      </div>
      <div className="flex items-center gap-2 mt-1">
        <button
          type="button"
          className="a-chip !p-1 shrink-0"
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
          <button type="button" className="a-chip !py-0.5 !px-2 !text-sm shrink-0" onClick={onTest} disabled={disabled || muted} aria-label={`Test ${label}`}>
            test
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
