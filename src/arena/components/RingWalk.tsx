import { useEffect, useState, type ReactNode } from "react";
import { introShot, type ArenaScene } from "../render/scene";
import { lite } from "../lib/color";
import { sfxCheer, sfxDrum } from "../lib/sfx";

export type Card = {
  name: string; color: string; corner: string;
  /** Short facts under the name, e.g. "Brawler", "12 wins, 3 losses". */
  facts: string[];
  quote?: string;
};
export type TapeRow = { label: string; left: ReactNode; right: ReactNode; better?: "L" | "R" };

/**
 * Captions over the entrances: each fighter's name card while they walk in,
 * then the tale of the tape as they face off. Follows the camera's own clock.
 */
export function RingWalk({ scene, event, left, right, tape, foot }: {
  scene: ArenaScene; event: ReactNode; left: Card; right: Card; tape: TapeRow[]; foot?: ReactNode;
}) {
  const [shot, setShot] = useState(() => introShot(scene.introAt));
  useEffect(() => {
    const id = window.setInterval(() => setShot(introShot(scene.introAt)), 60);
    return () => window.clearInterval(id);
  }, [scene]);
  // A drum hit and a roar for each fighter; the crowd holds its breath at the face-off.
  useEffect(() => { sfxDrum(shot === "both"); if (shot !== "both") sfxCheer(0.55); }, [shot]);

  return (
    <div className="absolute inset-0 z-10">
      <div className="s-letterbox top-0" /><div className="s-letterbox bottom-0" />
      <div className="absolute top-[calc(6vh+1rem)] left-[clamp(1rem,5vw,5rem)] right-28 a-display text-lg md:text-2xl [text-shadow:0_2px_12px_#000]">{event}</div>
      {shot === "both" ? <Tape rows={tape} left={left} right={right} /> : <NameCard key={shot} card={shot === "L" ? left : right} side={shot === "L" ? "l" : "r"} />}
      {foot && <div className="absolute bottom-0 inset-x-0 h-[6vh] min-h-10 flex items-center justify-center">{foot}</div>}
    </div>
  );
}

function NameCard({ card, side }: { card: Card; side: "l" | "r" }) {
  return (
    <div className={`s-namecard ${side}`}>
      <div className="a-display text-xl more" style={{ color: lite(card.color) }}>{card.corner}</div>
      <div className="a-title who">{card.name}</div>
      <div className="bar mt-3" style={{ background: card.color }} />
      <div className="more">
        <p className="mt-3 text-lg md:text-xl font-semibold [text-shadow:0_1px_8px_#000]">{card.facts.join(", ")}</p>
        {card.quote && <p className="mt-1 text-lg text-[#d9dade] [text-shadow:0_1px_8px_#000]">“{card.quote}”</p>}
      </div>
    </div>
  );
}

function Tape({ rows, left, right }: { rows: TapeRow[]; left: Card; right: Card }) {
  return (
    <section className="s-tape" aria-label="Tale of the tape">
      <div className="rounded-[4px] bg-[var(--glass)] border border-[var(--line)] px-4 pt-3 pb-1">
      <div className="grid grid-cols-[1fr_7rem_1fr] items-end gap-3 pb-2 border-b border-[var(--line-2)]">
        <div className="a-title text-2xl md:text-4xl text-right break-words min-w-0" style={{ color: lite(left.color) }}>{left.name}</div>
        <div className="a-display text-lg text-center a-muted pb-0.5">vs</div>
        <div className="a-title text-2xl md:text-4xl break-words min-w-0" style={{ color: lite(right.color) }}>{right.name}</div>
      </div>
        {rows.map((r) => (
          <div key={r.label} className="grid grid-cols-[1fr_7rem_1fr] items-baseline gap-3 py-1.5 border-b border-[var(--line)] last:border-0">
            <div className={`text-right a-display text-lg a-num ${r.better === "R" ? "a-muted" : ""}`}>{r.left}</div>
            <div className="text-center text-sm a-muted">{r.label}</div>
            <div className={`a-display text-lg a-num ${r.better === "L" ? "a-muted" : ""}`}>{r.right}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
