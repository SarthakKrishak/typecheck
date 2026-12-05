import { useEffect, useState, type ReactNode } from "react";
import { ArenaCanvas } from "../components/ArenaCanvas";
import { ShowcaseScene } from "../render/scene";
import { arenaFor, ROUND_SECONDS, SPORTS, STYLES, type ArenaInfo, type Sport } from "../game/rules";
import type { Opponent } from "../net/matchmaking";
import type { Career, FighterProfile } from "../store/useArenaStore";
import { SoundMixer, TrophyIcon } from "../components/ui";
import { crowdAmbience, warmCrowd } from "../lib/sfx";

export const COUNTDOWN_MS = 3600;

const styleLabel = (s: FighterProfile["style"]) => STYLES.find((x) => x.id === s)?.label ?? s;

function Poster({
  name, color, style, sport, catchphrase, facing, side, corner, badge, record,
}: {
  name: string; color: string; style: FighterProfile["style"]; sport: Sport; catchphrase: string;
  facing: 1 | -1; side: "l" | "r"; corner: string; badge: ReactNode; record: ReactNode;
}) {
  const [scene] = useState(() => new ShowcaseScene({ color, facing, style, sport, width: 360, height: 400 }));
  return (
    <article className={`a-card w-full max-w-[340px] overflow-hidden ${side === "l" ? "a-slide-l a-tilt-l" : "a-slide-r a-tilt-r"}`}>
      {/* Corner banner */}
      <header className="flex items-center justify-between gap-2 px-4 py-2 border-b-[3px] border-[var(--ink)]" style={{ background: color }}>
        <span className="a-display text-white text-lg tracking-wide [text-shadow:2px_2px_0_rgba(0,0,0,.35)]">{corner}</span>
        {badge}
      </header>
      {/* Portrait under a spotlight */}
      <div className="relative bg-[#fff8e1]">
        <div className="absolute inset-0 pointer-events-none" style={{ background: `radial-gradient(circle at 50% 80%, ${color}33, transparent 65%)` }} />
        <ArenaCanvas scene={scene} label={`${name} warming up`} />
      </div>
      {/* Ribbon nameplate */}
      <div className="relative -mt-7 mx-3">
        <div className="a-card a-card-flat px-3 py-1.5 text-center" style={{ background: "#fffdf7" }}>
          <div className="a-display text-3xl leading-tight truncate" style={{ color }}>{name}</div>
          <div className="a-muted text-base">{styleLabel(style)} · {record}</div>
        </div>
      </div>
      {/* Trash talk */}
      <div className="px-4 pt-3 pb-4 min-h-[4.2rem]">
        {catchphrase ? (
          <div className="a-sticky px-3 py-2 text-lg leading-snug italic">“{catchphrase}”</div>
        ) : (
          <div className="a-muted text-center italic">…stares silently across the ring.</div>
        )}
      </div>
    </article>
  );
}

function TapeRow({ label, left, right, l, r, compare = true }: {
  label: string; left: ReactNode; right: ReactNode; l?: number; r?: number; compare?: boolean;
}) {
  const lBetter = compare && l != null && r != null && l > r;
  const rBetter = compare && l != null && r != null && r > l;
  const cell = (v: ReactNode, better: boolean, align: string) => (
    <div className={`a-display text-xl ${align}`}><span className={better ? "a-hl" : ""}>{v}</span></div>
  );
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 py-1.5 border-b-2 border-dashed border-[rgba(27,27,31,0.2)] last:border-0">
      {cell(left, lBetter, "text-right")}
      <div className="a-muted text-sm uppercase tracking-wider text-center w-24">{label}</div>
      {cell(right, rBetter, "text-left")}
    </div>
  );
}

export function Versus({
  me, career, opponent, venue, sport, ranked, duel = false, startsAt, onDone,
}: {
  me: FighterProfile; career: Career; opponent: Opponent; venue: ArenaInfo; sport: Sport; ranked: boolean;
  duel?: boolean; startsAt: number; onDone: (skipTo?: number) => void;
}) {
  const sportInfo = SPORTS.find((x) => x.id === sport) ?? SPORTS[0]!;
  const [now, setNow] = useState(() => performance.now());
  const [t0] = useState(() => performance.now());
  const endAt = startsAt - COUNTDOWN_MS;
  const canSkip = !!opponent.isBot;

  useEffect(() => {
    // The crowd files in and starts chattering while fighters are introduced.
    void warmCrowd();
    crowdAmbience(true);
    const id = window.setInterval(() => {
      const n = performance.now();
      setNow(n);
      if (n >= endAt) onDone();
    }, 100);
    return () => window.clearInterval(id);
  }, [endAt, onDone]);

  useEffect(() => {
    if (!canSkip) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onDone(performance.now() + COUNTDOWN_MS); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canSkip, onDone]);

  const pct = Math.min(100, ((now - t0) / Math.max(1, endAt - t0)) * 100);
  const secs = Math.max(0, Math.ceil((endAt - now) / 1000));
  const o = opponent.stats;
  const bot = opponent.isBot;
  const meRate = career.played ? Math.round((career.wins / career.played) * 100) : undefined;
  const oRate = !bot && o && o.played ? Math.round((o.wins / o.played) * 100) : undefined;
  const oLosses = Math.max(0, (o?.played ?? 0) - (o?.wins ?? 0));
  const botWpm = opponent.bot?.wpm ?? opponent.tier?.wpm ?? 0;

  return (
    <div className="min-h-screen flex flex-col items-center px-4 py-6 relative">
      <div className="absolute top-4 right-4 z-20"><SoundMixer /></div>

      <div className="text-center a-enter">
        <div className="a-badge">{duel ? "FRIENDLY DUEL" : ranked ? "RANKED BOUT" : "PRACTICE BOUT"} · {sportInfo.label} · {ROUND_SECONDS}s round</div>
        <h1 className="a-display text-3xl md:text-4xl mt-2">
          {sportInfo.label} tonight at the <span className="a-hl">{venue.name}</span>
        </h1>
      </div>

      <div className="mt-6 w-full max-w-6xl grid lg:grid-cols-[1fr_minmax(300px,380px)_1fr] items-start gap-6 lg:gap-8 justify-items-center">
        <Poster
          name={me.name} color={me.color} style={me.style} sport={sport} catchphrase={me.catchphrase}
          facing={1} side="l" corner="YOUR CORNER"
          badge={<span className="a-badge"><TrophyIcon className="w-4 h-4" />{career.trophies}</span>}
          record={<>{career.wins}W–{career.losses}L</>}
        />

        {/* Tale of the tape */}
        <section className="w-full a-enter order-first lg:order-none" aria-label="Tale of the tape">
          <div className="a-vs text-center select-none" aria-hidden>VS</div>
          <div className="a-card p-4 mt-2">
            <h2 className="a-display text-xl text-center mb-1">Tale of the tape</h2>
            <TapeRow label="record" left={`${career.wins}–${career.losses}`} right={bot ? "CPU" : `${o?.wins ?? 0}–${oLosses}`}
              l={career.wins} r={bot ? undefined : o?.wins} />
            <TapeRow label="win rate" left={meRate != null ? `${meRate}%` : "—"} right={oRate != null ? `${oRate}%` : "—"} l={meRate} r={oRate} />
            <TapeRow label={bot ? "speed" : "best wpm"} left={career.bestWpm || "—"} right={bot ? `~${botWpm}` : o?.bestWpm || "—"}
              l={career.bestWpm || undefined} r={bot ? botWpm : o?.bestWpm || undefined} />
            <TapeRow label="trophies" left={career.trophies} right={bot && !o ? opponent.tier?.label ?? "CPU" : o?.trophies ?? 0}
              l={career.trophies} r={o?.trophies} />
            <TapeRow label="arena" compare={false}
              left={<span className="text-base">{arenaFor(career.trophies).name}</span>}
              right={<span className="text-base">{opponent.cpuArena ?? (bot ? "House CPU" : arenaFor(o?.trophies ?? 0).name)}</span>} />
            <TapeRow label="style" compare={false}
              left={<span className="text-base">{styleLabel(me.style)}</span>}
              right={<span className="text-base">{styleLabel(opponent.style)}</span>} />
            {bot && (
              <p className="text-center a-muted text-sm mt-2">
                CPU accuracy ~{Math.round((opponent.bot?.accuracy ?? 0.94) * 100)}% · {opponent.tier?.blurb}
              </p>
            )}
          </div>
        </section>

        <Poster
          name={opponent.name} color={opponent.color} style={opponent.style} sport={sport} catchphrase={opponent.catchphrase}
          facing={-1} side="r" corner={opponent.isBot ? "CPU CORNER" : duel ? "YOUR FRIEND" : "CHALLENGER"}
          badge={bot
            ? <span className="a-badge" style={{ background: "#e0e7ff" }}>🤖 CPU · {opponent.cpuArena ?? opponent.tier?.label}</span>
            : <span className="a-badge"><TrophyIcon className="w-4 h-4" />{o?.trophies ?? 0}</span>}
          record={bot ? <>CPU</> : <>{o?.wins ?? 0}W–{oLosses}L</>}
        />
      </div>

      <div className="mt-8 w-full max-w-md text-center">
        <div className="a-progress"><div style={{ width: `${pct}%` }} /></div>
        <p className="mt-3 a-muted text-lg" aria-live="polite">
          Fighters to the centre of the ring… the bell rings in <b>{secs}s</b>.
          {canSkip && <> <button type="button" className="a-link bg-transparent border-0 p-0 text-[inherit]" onClick={() => onDone(performance.now() + COUNTDOWN_MS)}>skip (Enter)</button></>}
        </p>
      </div>
    </div>
  );
}
