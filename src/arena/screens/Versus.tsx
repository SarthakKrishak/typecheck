import { useEffect, useState } from "react";
import { ArenaCanvas } from "../components/ArenaCanvas";
import { RingWalk, type Card, type TapeRow } from "../components/RingWalk";
import type { ArenaScene } from "../render/scene";
import { arenaFor, SPORTS, STYLES, type ArenaInfo, type Sport } from "../game/rules";
import { COUNTDOWN_MS, type FightLink, type Opponent } from "../net/matchmaking";
import type { Career, FighterProfile } from "../store/useArenaStore";
import { SoundMixer } from "../components/ui";
import { crowdAmbience, crowdLevel, warmCrowd } from "../lib/sfx";

const styleLabel = (s: FighterProfile["style"]) => STYLES.find((x) => x.id === s)?.label ?? s;
const record = (wins: number, played: number) => (played ? `${wins} ${wins === 1 ? "win" : "wins"} in ${played} ${played === 1 ? "bout" : "bouts"}` : "first bout");
const better = (l?: number, r?: number) => (l == null || r == null || l === r ? undefined : l > r ? "L" : "R") as TapeRow["better"];

/** The entrances: both fighters walk to the ring, then face off, until the 3-2-1. */
export function Versus({
  scene, me, career, opponent, venue, sport, ranked, duel = false, startsAt, link, onDone,
}: {
  scene: ArenaScene;
  me: FighterProfile; career: Career; opponent: Opponent; venue: ArenaInfo; sport: Sport; ranked: boolean;
  duel?: boolean; startsAt: number; link: FightLink | null; onDone: (skipTo?: number) => void;
}) {
  const endAt = startsAt - COUNTDOWN_MS;
  const [secs, setSecs] = useState(() => Math.ceil(Math.max(0, endAt - performance.now()) / 1000));
  const canSkip = !!opponent.isBot;

  useEffect(() => {
    void warmCrowd();
    crowdAmbience(true);
    const id = window.setInterval(() => {
      const left = endAt - performance.now();
      setSecs(Math.max(0, Math.ceil(left / 1000)));
      crowdLevel(scene.excitement);
      // Rival already gone: go straight to the ring for the result.
      if (left <= 0 || link?.early) onDone();
    }, 100);
    return () => window.clearInterval(id);
  }, [endAt, link, onDone, scene]);

  useEffect(() => {
    if (!canSkip) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.("button, input")) return; // e.g. the sound mixer
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onDone(performance.now() + COUNTDOWN_MS); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canSkip, onDone]);

  const bot = opponent.isBot, o = opponent.stats;
  const meRate = career.played ? Math.round((career.wins / career.played) * 100) : undefined;
  const oRate = o?.played ? Math.round((o.wins / o.played) * 100) : undefined;
  const oWpm = bot ? opponent.bot?.wpm ?? opponent.tier?.wpm : o?.bestWpm || undefined;
  const pct = (n?: number) => (n == null ? "—" : `${n}%`);

  const left: Card = { name: me.name, color: me.color, corner: "Your corner", facts: [styleLabel(me.style), record(career.wins, career.played)], quote: me.catchphrase.trim() };
  const right: Card = {
    name: opponent.name, color: opponent.color, quote: opponent.catchphrase.trim(),
    corner: bot ? `CPU, ${opponent.cpuArena ?? opponent.tier?.label ?? "house fighter"}` : duel ? "Your friend" : "Challenger",
    facts: [styleLabel(opponent.style), bot && !o ? `types about ${oWpm} wpm` : record(o?.wins ?? 0, o?.played ?? 0)],
  };
  const tape: TapeRow[] = [
    { label: "win rate", left: pct(meRate), right: pct(oRate), better: better(meRate, oRate) },
    { label: bot ? "speed (wpm)" : "best wpm", left: career.bestWpm || "—", right: oWpm ?? "—", better: better(career.bestWpm || undefined, oWpm) },
    { label: "trophies", left: career.trophies, right: o?.trophies ?? "—", better: better(career.trophies, o?.trophies) },
    { label: "home arena", left: arenaFor(career.trophies).name, right: opponent.cpuArena ?? (o ? arenaFor(o.trophies).name : "House CPU") },
  ];

  return (
    <div className="fixed inset-0 overflow-hidden bg-black">
      <ArenaCanvas scene={scene} fill label={`${me.name} and ${opponent.name} walk to the ring`} />
      <RingWalk
        scene={scene} left={left} right={right} tape={tape}
        event={<>{SPORTS.find((x) => x.id === sport)?.label} at the {venue.name}<span className="block text-base font-normal text-[#c9cbd1]">{duel ? "Friendly duel" : ranked ? "Ranked bout" : "Practice bout"}</span></>}
        foot={
          <p className="text-base text-[#c9cbd1] a-num">
            The bell rings in {secs + Math.round(COUNTDOWN_MS / 1000)}s
            {canSkip && <button type="button" className="a-link ml-4 bg-transparent border-0 p-1 text-white" onClick={() => onDone(performance.now() + COUNTDOWN_MS)}>Skip (Enter)</button>}
          </p>
        }
      />
      <div className="absolute top-[calc(6vh+0.8rem)] right-4 z-20"><SoundMixer /></div>
    </div>
  );
}
