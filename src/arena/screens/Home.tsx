import { useEffect, useMemo, useRef, useState } from "react";
import { ArenaCanvas } from "../components/ArenaCanvas";
import { ArenaScene } from "../render/scene";
import {
  ARENAS, HEAVY_AT, MAX_HP, MISS_SELF_DAMAGE, ROUND_SECONDS, SPECIAL_EVERY, wordAttack,
  type AttackKind,
} from "../game/rules";
import { fightWords } from "../net/matchmaking";
import { useArenaStore } from "../store/useArenaStore";
import {
  BananaIcon, BoltIcon, ClockIcon, CreatorCredit, FistIcon, HeartIcon, HpBar, LadderIcon, Logo, TrophyIcon,
} from "../components/ui";

type Feed = { by: "L" | "R"; word: string; kind: AttackKind | "miss"; dmg: number; id: number };

/** Auto-playing exhibition bout for the hero. */
function useDemoFight(scene: ArenaScene) {
  const [hp, setHp] = useState({ L: MAX_HP, R: MAX_HP });
  const [feed, setFeed] = useState<Feed | null>(null);
  const hpRef = useRef({ L: MAX_HP, R: MAX_HP });
  const combo = useRef({ L: 0, R: 0 });
  const n = useRef(0);

  useEffect(() => {
    const words = fightWords(400);
    let timer = 0;
    let alive = true;
    const step = () => {
      if (!alive) return;
      const h = hpRef.current;
      if (h.L <= 0 || h.R <= 0) {
        timer = window.setTimeout(() => {
          hpRef.current = { L: MAX_HP, R: MAX_HP };
          combo.current = { L: 0, R: 0 };
          scene.reset();
          setHp({ L: MAX_HP, R: MAX_HP });
          setFeed(null);
          step();
        }, 4200);
        return;
      }
      // Lefty is a bit faster so the hero usually ends with a red win — but not always.
      const by: "L" | "R" = Math.random() < 0.56 ? "L" : "R";
      const other = by === "L" ? "R" : "L";
      const word = words[n.current++ % words.length]!;
      if (Math.random() < 0.1) {
        combo.current[by] = 0;
        h[by] = Math.max(0, h[by] - MISS_SELF_DAMAGE);
        scene.stumble(by, MISS_SELF_DAMAGE, { ko: h[by] <= 0 });
        setFeed({ by, word, kind: "miss", dmg: MISS_SELF_DAMAGE, id: n.current });
      } else {
        combo.current[by]++;
        const a = wordAttack(word, combo.current[by], by === "L" ? "brawler" : "kicker", n.current);
        const dmg = a.dmg * 1.6; // exhibition pacing: quicker KOs
        h[other] = Math.max(0, h[other] - dmg);
        scene.attack(by, a.kind, dmg, a.heavy, { ko: h[other] <= 0 });
        setFeed({ by, word, kind: a.kind, dmg, id: n.current });
      }
      setHp({ ...h });
      timer = window.setTimeout(step, 520 + Math.random() * 700);
    };
    timer = window.setTimeout(step, 1200);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [scene]);

  return { hp, feed };
}

const FACTS = [
  { icon: FistIcon, title: "1 word = 1 punch", body: "Type a word cleanly and hit space: your stickman throws a blow. Longer words hit harder." },
  { icon: BoltIcon, title: `${SPECIAL_EVERY}-word combo = special move`, body: `Chain ${HEAVY_AT} clean words for heavy hits. Every ${SPECIAL_EVERY}th unleashes a flying kick worth 2.5× damage.` },
  { icon: BananaIcon, title: "Typos trip you up", body: `Submit a misspelled word and you stumble, losing ${MISS_SELF_DAMAGE} HP. Any wrong key breaks your combo.` },
  { icon: ClockIcon, title: `${ROUND_SECONDS}-second rounds`, body: "First to drop the other to zero HP wins by K.O. Otherwise, whoever has more health when the bell rings." },
  { icon: LadderIcon, title: `${ARENAS.length} arenas to climb`, body: "Win ranked bouts for trophies. Start in the Backyard and work your way up to the Hall of Legends." },
  { icon: HeartIcon, title: "Free, no sign-up", body: "No ads, no accounts. Your stats live in your browser. Just pick a name and fight." },
];

const NUMBERS = [
  { n: "~40", label: "WPM is an average typist.", sub: "In the arena that's about 40 punches a minute." },
  { n: "80+", label: "WPM fighters", sub: "can K.O. an idle opponent in well under a minute." },
  { n: "0", label: "logins required", sub: "Type a name, step into the ring." },
];

export function Home({ onEnter, onPractice }: { onEnter: () => void; onPractice: () => void }) {
  const scene = useMemo(() => {
    const s = new ArenaScene({ leftColor: "#e63946", rightColor: "#1d4ed8" });
    s.venue = "MAIN EVENT TONIGHT";
    s.venueAccent = "#e63946";
    s.setStyles("brawler", "kicker");
    return s;
  }, []);
  const { hp, feed } = useDemoFight(scene);
  const name = useArenaStore((s) => s.profile.name);
  const trophies = useArenaStore((s) => s.career.trophies);

  return (
    <div className="a-enter">
      {/* Nav */}
      <header className="max-w-6xl mx-auto px-5 pt-5 flex items-center justify-between gap-4">
        <Logo />
        <nav className="hidden md:flex items-center gap-6 text-lg">
          <a className="a-link" href="#facts">Rules</a>
          <a className="a-link" href="#how">How it works</a>
          <a className="a-link" href="#ladder">Arenas</a>
          <a className="a-link" href="/classic">Classic test</a>
        </nav>
        <button type="button" className="a-btn a-btn-sm a-btn-hl" onClick={onEnter}>Fight now →</button>
      </header>

      {/* Hero */}
      <section className="max-w-6xl mx-auto px-5 pt-8 md:pt-12 text-center">
        <p className="a-badge a-tilt-l mb-4">✏️ a typing game drawn in pencil</p>
        <h1 className="a-display text-5xl md:text-7xl leading-[0.95]">
          Your keyboard is <span className="a-scribble text-[var(--red)]">your fist.</span>
        </h1>
        <p className="mt-5 text-xl md:text-2xl max-w-2xl mx-auto a-muted">
          Every word you type throws a punch. Every typo makes you trip. Out-type your rival in a hand-drawn
          wrestling ring while the crowd goes wild.
        </p>

        <div className="relative mt-8 a-card p-2 md:p-3 a-tilt-r" style={{ transform: "rotate(0.4deg)" }}>
          <div className="relative overflow-hidden" style={{ borderRadius: "10px 22px 10px 18px" }}>
            <ArenaCanvas scene={scene} maxDpr={1.5} label="Two stickmen fighting in a wrestling ring surrounded by a cheering crowd" />
            <div className="absolute inset-x-0 top-0 p-2 md:p-4 flex justify-between gap-4 pointer-events-none">
              <div className="w-[30%] text-left">
                <div className="a-hud-name text-sm md:text-base mb-1">{name || "YOU"}</div>
                <HpBar hp={hp.L} color="#e63946" dir="ltr" />
              </div>
              <div className="w-[30%] text-right">
                <div className="a-hud-name text-sm md:text-base mb-1">RIVAL</div>
                <HpBar hp={hp.R} color="#1d4ed8" dir="rtl" />
              </div>
            </div>
          </div>
          <div className="h-9 mt-2 flex items-center justify-center text-lg" aria-live="off">
            {feed && (
              <span key={feed.id} className="a-enter a-mono">
                {feed.by === "L" ? "🔴" : "🔵"} typed “<b>{feed.word}</b>”{" "}
                {feed.kind === "miss"
                  ? <span className="text-[var(--red)]">→ typo! stumbles −{MISS_SELF_DAMAGE}</span>
                  : <>→ <span className="a-hl uppercase">{feed.kind}</span> −{Math.round(feed.dmg)}</>}
              </span>
            )}
          </div>
        </div>

        <div className="mt-10 flex flex-col sm:flex-row items-center justify-center gap-5">
          <button type="button" className="a-btn a-btn-red a-btn-lg" onClick={onEnter}>
            ⚔ Enter the Arena
          </button>
          <button type="button" className="a-btn" onClick={onPractice}>Practice vs CPU</button>
        </div>
        {trophies > 0 && <p className="mt-4 a-muted">Welcome back{name ? `, ${name}` : ""}. You've got {trophies} 🏆.</p>}
      </section>

      {/* Numbers */}
      <section className="max-w-5xl mx-auto px-5 mt-24 grid md:grid-cols-3 gap-8">
        {NUMBERS.map((x, i) => (
          <div key={x.label} className={`a-sticky p-5 ${i % 2 ? "a-tilt-r" : "a-tilt-l"}`}>
            <div className="a-display text-5xl text-[var(--red)]">{x.n}</div>
            <div className="text-xl mt-1"><b>{x.label}</b></div>
            <div className="a-muted">{x.sub}</div>
          </div>
        ))}
      </section>

      {/* Facts */}
      <section id="facts" className="max-w-6xl mx-auto px-5 mt-28 scroll-mt-8">
        <h2 className="a-display text-4xl md:text-5xl text-center">The <span className="a-hl">rules of the ring</span></h2>
        <p className="text-center a-muted text-xl mt-3">Simple enough to learn in one round. Hard to master.</p>
        <div className="mt-12 grid sm:grid-cols-2 lg:grid-cols-3 gap-8">
          {FACTS.map((f, i) => (
            <article key={f.title} className={`a-card a-tape p-6 pt-7 ${i % 3 === 1 ? "a-tilt-r" : i % 3 === 2 ? "a-tilt-l" : ""}`}>
              <f.icon className="w-14 h-14" />
              <h3 className="a-display text-2xl mt-3">{f.title}</h3>
              <p className="mt-2 text-lg a-muted">{f.body}</p>
            </article>
          ))}
        </div>
      </section>

      {/* How it works */}
      <section id="how" className="max-w-5xl mx-auto px-5 mt-28 scroll-mt-8">
        <h2 className="a-display text-4xl md:text-5xl text-center">How a bout goes down</h2>
        <ol className="mt-12 grid md:grid-cols-3 gap-10 list-none p-0">
          {[
            { t: "Pick your fighter", d: "Choose a name, an ink colour, a fighting style and a trash-talk line." },
            { t: "Get matched", d: "We find you an opponent near your level, or a CPU sparring partner if the gym is empty." },
            { t: "Type to throw", d: "Words appear under the ring. Type them clean and fast. Watch your stickman go to work." },
          ].map((s, i) => (
            <li key={s.t} className="relative">
              <div className="a-display text-7xl text-[var(--red)] opacity-90 leading-none">{i + 1}</div>
              <h3 className="a-display text-2xl mt-2"><span className="a-hl">{s.t}</span></h3>
              <p className="text-lg mt-2 a-muted">{s.d}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* Arena ladder */}
      <section id="ladder" className="max-w-5xl mx-auto px-5 mt-28 scroll-mt-8">
        <h2 className="a-display text-4xl md:text-5xl text-center">Climb {ARENAS.length} arenas</h2>
        <p className="text-center a-muted text-xl mt-3">+30 🏆 for a win (+6 more for a K.O.), −18 for a loss.</p>
        <div className="mt-12 flex flex-col-reverse gap-3">
          {ARENAS.map((a, i) => {
            const mine = trophies >= a.min && (ARENAS[i + 1] ? trophies < ARENAS[i + 1]!.min : true);
            return (
              <div
                key={a.id}
                className={`a-card a-card-flat flex items-center gap-4 px-5 py-3 ${mine ? "ring-4 ring-[var(--hl)]" : ""}`}
                style={{ marginLeft: `${i * 4}%`, marginRight: `${(ARENAS.length - 1 - i) * 4}%`, background: `${a.accent}14` }}
              >
                <span className="a-display text-2xl w-8 text-center" style={{ color: a.accent }}>{i + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="a-display text-xl">{a.name} {mine && <span className="a-badge ml-2">you are here</span>}</div>
                  <div className="a-muted truncate">{a.blurb}</div>
                </div>
                <span className="a-display text-lg whitespace-nowrap flex items-center gap-1"><TrophyIcon className="w-5 h-5" />{a.min}+</span>
              </div>
            );
          })}
        </div>
      </section>

      {/* Final CTA */}
      <section className="max-w-4xl mx-auto px-5 mt-28 mb-10 text-center">
        <div className="a-card p-10 a-tilt-l">
          <h2 className="a-display text-4xl md:text-5xl">The crowd is waiting.</h2>
          <p className="text-xl a-muted mt-3">Warm up your fingers. The bell rings in 3… 2…</p>
          <button type="button" className="a-btn a-btn-red a-btn-lg mt-7" onClick={onEnter}>⚔ Enter the Arena</button>
        </div>
      </section>

      <footer className="max-w-6xl mx-auto px-5 py-10 flex flex-col md:flex-row items-center justify-between gap-4 a-muted text-lg">
        <CreatorCredit />
        <span className="flex gap-5 items-center">
          <span>Drawn with a 2B pencil.</span>
          <a className="a-link" href="/classic">Classic typing test</a>
        </span>
      </footer>
    </div>
  );
}
