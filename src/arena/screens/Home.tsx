import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArenaCanvas } from "../components/ArenaCanvas";
import { ArenaScene, ShowcaseScene } from "../render/scene";
import {
  ARENAS, HEAVY_AT, MAX_HP, MISS_SELF_DAMAGE, ROUND_SECONDS, SPECIAL_EVERY, SPORTS, wordAttack,
  type AttackKind, type Sport,
} from "../game/rules";
import { fightWords } from "../net/matchmaking";
import { cachedBoard, fetchBoard, houseFighters, type LbPlayer } from "../net/leaderboard";
import { useArenaStore } from "../store/useArenaStore";
import {
  BananaIcon, BoltIcon, ClockIcon, CreatorCredit, FistIcon, HeartIcon, HpBar, LadderIcon, Logo, SportIcon, TrophyIcon,
} from "../components/ui";

type Feed = { by: "L" | "R"; word: string; kind: AttackKind | "miss"; dmg: number; id: number; you?: boolean };

/** Exhibition bout for the hero. The visitor can take over the red corner by typing. */
function useDemoFight(scene: ArenaScene, onCycle: () => void) {
  const [hp, setHp] = useState({ L: MAX_HP, R: MAX_HP });
  const [feed, setFeed] = useState<Feed | null>(null);
  const hpRef = useRef({ L: MAX_HP, R: MAX_HP });
  const combo = useRef({ L: 0, R: 0 });
  const n = useRef(0);
  const youUntil = useRef(0); // while the visitor is typing, red is theirs
  const cycleRef = useRef(onCycle);
  cycleRef.current = onCycle;
  const words = useMemo(() => fightWords(400), []);

  const land = useCallback((by: "L" | "R", word: string, you = false) => {
    const h = hpRef.current;
    if (h.L <= 0 || h.R <= 0) return;
    const other = by === "L" ? "R" : "L";
    combo.current[by]++;
    const a = wordAttack(word, combo.current[by], by === "L" ? "brawler" : "kicker", n.current++);
    const dmg = a.dmg * 1.6; // exhibition pacing: quicker K.O.s
    h[other] = Math.max(0, h[other] - dmg);
    scene.attack(by, a.kind, dmg, a.heavy, { ko: h[other] <= 0 });
    setFeed({ by, word, kind: a.kind, dmg, id: n.current, you });
    setHp({ ...h });
  }, [scene]);

  const trip = useCallback((by: "L" | "R", word: string, you = false) => {
    const h = hpRef.current;
    if (h.L <= 0 || h.R <= 0) return;
    combo.current[by] = 0;
    h[by] = Math.max(0, h[by] - MISS_SELF_DAMAGE);
    scene.stumble(by, MISS_SELF_DAMAGE, { ko: h[by] <= 0 });
    setFeed({ by, word, kind: "miss", dmg: MISS_SELF_DAMAGE, id: ++n.current, you });
    setHp({ ...h });
  }, [scene]);

  useEffect(() => {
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
          cycleRef.current();
          step();
        }, 4200);
        return;
      }
      const playerOn = performance.now() < youUntil.current;
      // Red is a little faster so the hero usually ends with a red win; when
      // the visitor is typing, only blue auto-fights (and a bit slower).
      const by: "L" | "R" = playerOn ? "R" : Math.random() < 0.56 ? "L" : "R";
      const word = words[n.current % words.length]!;
      if (Math.random() < 0.1) trip(by, word); else land(by, word);
      timer = window.setTimeout(step, playerOn ? 900 + Math.random() * 700 : 520 + Math.random() * 700);
    };
    timer = window.setTimeout(step, 1200);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [scene, words, land, trip]);

  const player = useCallback((word: string, ok: boolean) => {
    youUntil.current = performance.now() + 5000;
    if (ok) land("L", word, true); else trip("L", word, true);
  }, [land, trip]);

  return { hp, feed, player, words };
}

/** The "type to try it" strip under the hero ring. */
function TryIt({ onWord }: { onWord: (word: string, ok: boolean) => void }) {
  const [words] = useState(() => fightWords(300));
  const [idx, setIdx] = useState(0);
  const [typed, setTyped] = useState("");
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const word = words[idx % words.length]!;
  const onChange = (v: string) => {
    if (/\s/.test(v)) {
      const t = v.trim();
      if (t) { onWord(word, t === word); setIdx((i) => i + 1); }
      setTyped("");
      return;
    }
    setTyped(v.slice(0, word.length + 6));
  };
  return (
    <div
      className={`a-typebox mt-3 !py-2.5 text-left cursor-text ${focused ? "" : "opacity-90"}`}
      onMouseDown={(e) => { e.preventDefault(); ref.current?.focus(); }}
    >
      <input
        ref={ref}
        className="a-hidden-input"
        aria-label="Try it: type the highlighted word, then press space to throw a punch"
        value={typed}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onPaste={(e) => e.preventDefault()}
        autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
      />
      <div className="flex items-center gap-3 flex-wrap">
        <span className="a-badge shrink-0">{focused ? "✍ your turn" : "✍ try it"}</span>
        <div className="a-words !text-xl flex-1 min-w-0" aria-hidden>
          <span className="a-word current !text-2xl">
            {[...word].map((ch, i) => (
              <span key={i} className={`a-ch ${typed[i] == null ? (i === typed.length && focused ? "a-cur" : "") : typed[i] === ch ? "ok" : "bad"}`}>{ch}</span>
            ))}
            {typed.length > word.length && <span className="a-ch extra">{typed.slice(word.length)}</span>}
          </span>
          {words.slice(idx + 1, idx + 6).map((w, i) => <span key={idx + i} className="a-word">{w}</span>)}
        </div>
      </div>
      <p className="text-sm a-muted mt-1">
        {focused ? "Type the word, then space: your red fighter swings. Typos make you trip." : "Click here and type the words to take over the red corner."}
      </p>
    </div>
  );
}

const FACTS = [
  { icon: FistIcon, title: "1 word = 1 hit", body: "Type a word cleanly and hit space: your stickman strikes. Longer words hit harder." },
  { icon: BoltIcon, title: `${SPECIAL_EVERY}-word combo = special move`, body: `Chain ${HEAVY_AT} clean words for heavy hits. Every ${SPECIAL_EVERY}th unleashes a special worth 2.5× damage.` },
  { icon: BananaIcon, title: "Typos trip you up", body: `Submit a misspelled word and you stumble, losing ${MISS_SELF_DAMAGE} HP. Any wrong key breaks your combo.` },
  { icon: ClockIcon, title: `${ROUND_SECONDS}-second rounds`, body: "First to drop the other to zero HP wins by K.O. Otherwise, whoever has more health when the bell rings." },
  { icon: LadderIcon, title: `${ARENAS.length} arenas to climb`, body: "Win ranked bouts for trophies. Start in the Backyard and work your way up to the Hall of Legends." },
  { icon: HeartIcon, title: "Free, no sign-up", body: "No ads, no accounts. Your stats live in your browser. Pick a name and fight." },
];

const FAQ = [
  { q: "Is it really free?", a: "Yes. No ads, no account, nothing to buy." },
  { q: "Do I need to sign up?", a: "No. Your fighter and stats are saved in this browser. Clearing your site data resets them." },
  { q: "How does online matchmaking work?", a: "“Find an opponent” looks for a real player for up to 30 seconds, preferring someone near your trophy count. If nobody shows up, a CPU fighter from your arena steps in, and it's always labelled CPU. You can also skip straight to the CPU." },
  { q: "Can I fight my friends?", a: "Yes. “Challenge a friend” gives you a private link. The bout starts when they open it and accept. Friendly duels don't change trophies, and you can rematch with one click." },
  { q: "Which sports are there?", a: "Boxing, Kung Fu, Fencing and Archery. They look, move and sound different, but the damage rules are identical, so it's always a fair fight." },
  { q: "How is damage calculated?", a: `A clean word deals 1 + 0.35 × its letters. From ${HEAVY_AT} clean words in a row hits become heavy (×1.5), and every ${SPECIAL_EVERY}th is a special (×2.5). A misspelled word costs you ${MISS_SELF_DAMAGE} HP.` },
  { q: "Does it work on a phone?", a: "Yes, with the on-screen keyboard, though a real keyboard is where the K.O.s happen." },
];

const SPORT_COLOR: Record<Sport, string> = { boxing: "#e63946", kungfu: "#15803d", fencing: "#1d4ed8", archery: "#ea580c" };

function SportCard({ sport, tilt }: { sport: (typeof SPORTS)[number]; tilt: string }) {
  const [scene] = useState(() => new ShowcaseScene({ color: SPORT_COLOR[sport.id], facing: 1, style: "brawler", sport: sport.id, width: 300, height: 300 }));
  return (
    <article className={`a-card overflow-hidden ${tilt}`}>
      <div className="bg-[#fff8e1] border-b-[2.5px] border-[var(--ink)]">
        <ArenaCanvas scene={scene} label={`A ${sport.label} fighter warming up`} />
      </div>
      <div className="p-5">
        <h3 className="a-display text-2xl flex items-center gap-2"><SportIcon sport={sport.id} className="w-8 h-8" />{sport.label}</h3>
        <p className="mt-1 text-lg a-muted">{sport.blurb}</p>
      </div>
    </article>
  );
}

function LeaderboardTeaser({ onEnter }: { onEnter: () => void }) {
  const [rows, setRows] = useState<LbPlayer[]>(() => merge(cachedBoard(0)?.players ?? []));
  const [live, setLive] = useState(false);
  useEffect(() => {
    const ac = new AbortController();
    fetchBoard(0, ac.signal).then((b) => { setRows(merge(b.players)); setLive(b.live); }, () => {});
    return () => ac.abort();
  }, []);
  return (
    <div className="a-card p-5 md:p-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h3 className="a-display text-2xl flex items-center gap-2"><TrophyIcon className="w-7 h-7" /> Backyard Brawl: top fighters</h3>
        <span className="a-badge">{live ? "● live" : "house fighters"}</span>
      </div>
      <ol className="mt-3 list-none p-0 m-0">
        {rows.slice(0, 5).map((p, i) => (
          <li key={p.pid} className="flex items-center gap-3 py-1.5 border-b-2 border-dashed border-[rgba(27,27,31,0.15)] last:border-0 text-lg">
            <span className="a-display w-7">{["🥇", "🥈", "🥉"][i] ?? i + 1}</span>
            <span className="w-3 h-3 rounded-full border-2 border-[var(--ink)]" style={{ background: p.color }} aria-hidden />
            <span className="flex-1 truncate">{p.name}{p.cpu && <span className="a-badge ml-2 !text-[0.6rem] !py-0" style={{ background: "#e0e7ff" }}>CPU</span>}</span>
            <span className="a-display">{p.trophies} 🏆</span>
          </li>
        ))}
      </ol>
      <button type="button" className="a-btn a-btn-sm mt-4" onClick={onEnter}>Claim your spot →</button>
    </div>
  );
}

function merge(real: LbPlayer[]): LbPlayer[] {
  return [...real, ...houseFighters(0)].sort((a, b) => b.trophies - a.trophies);
}

export function Home({ onEnter, onPractice }: { onEnter: () => void; onPractice: () => void }) {
  const [pinned, setPinned] = useState<Sport | null>(null);
  const [sport, setSport] = useState<Sport>("boxing");
  const scene = useMemo(() => {
    const s = new ArenaScene({ leftColor: "#e63946", rightColor: "#1d4ed8" });
    s.venue = "MAIN EVENT TONIGHT";
    s.venueAccent = "#e63946";
    s.setStyles("brawler", "kicker");
    return s;
  }, []);
  useEffect(() => { scene.setSport(sport); }, [scene, sport]);
  // Until the visitor picks one, the exhibition rotates sports after each K.O.
  const onCycle = useCallback(() => {
    if (pinned) return;
    setSport((s) => SPORTS[(SPORTS.findIndex((x) => x.id === s) + 1) % SPORTS.length]!.id);
  }, [pinned]);
  const { hp, feed, player } = useDemoFight(scene, onCycle);
  const name = useArenaStore((s) => s.profile.name);
  const trophies = useArenaStore((s) => s.career.trophies);

  return (
    <div className="a-enter">
      {/* Nav */}
      <header className="max-w-6xl mx-auto px-5 pt-5 flex items-center justify-between gap-4">
        <Logo />
        <nav className="hidden md:flex items-center gap-6 text-lg" aria-label="Sections">
          <a className="a-link" href="#sports">Sports</a>
          <a className="a-link" href="#facts">Rules</a>
          <a className="a-link" href="#ladder">Arenas</a>
          <a className="a-link" href="#faq">FAQ</a>
          <a className="a-link" href="/classic">Classic test</a>
        </nav>
        <button type="button" className="a-btn a-btn-sm a-btn-hl" onClick={onEnter}>Fight now →</button>
      </header>

      {/* Hero */}
      <section className="max-w-6xl mx-auto px-5 pt-8 md:pt-10 text-center">
        <p className="a-badge a-tilt-l mb-4">✏️ a typing game drawn in pencil</p>
        <h1 className="a-display text-5xl md:text-7xl leading-[0.95]">
          Your keyboard is <span className="a-scribble text-[var(--red)]">your fist.</span>
        </h1>
        <p className="mt-5 text-xl md:text-2xl max-w-2xl mx-auto a-muted">
          Every word you type lands a hit. Every typo makes you trip. Out-type real rivals in boxing, kung fu,
          fencing or archery while a hand-drawn crowd goes wild.
        </p>

        <div className="mt-7 inline-flex gap-2 flex-wrap justify-center" role="tablist" aria-label="Exhibition sport">
          {SPORTS.map((sp) => (
            <button
              key={sp.id}
              type="button"
              role="tab"
              aria-selected={sport === sp.id}
              className="a-chip flex items-center gap-2"
              aria-pressed={sport === sp.id}
              onClick={() => { setPinned(sp.id); setSport(sp.id); }}
            >
              <SportIcon sport={sp.id} className="w-5 h-5" /> {sp.label}
            </button>
          ))}
        </div>

        <div className="relative mt-4 a-card p-2 md:p-3" style={{ transform: "rotate(0.4deg)" }}>
          <div className="relative overflow-hidden" style={{ borderRadius: "10px 22px 10px 18px" }}>
            <ArenaCanvas scene={scene} maxDpr={1.5} label={`Two stickmen in a ${sport} bout surrounded by a cheering crowd`} />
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
          <TryIt onWord={player} />
          <div className="h-8 mt-1 flex items-center justify-center text-base md:text-lg" aria-live="off">
            {feed && (
              <span key={feed.id} className="a-enter a-mono truncate">
                {feed.by === "L" ? "🔴" : "🔵"} {feed.you ? "you typed" : "typed"} “<b>{feed.word}</b>”{" "}
                {feed.kind === "miss"
                  ? <span className="text-[var(--red)]">→ typo! stumbles −{MISS_SELF_DAMAGE}</span>
                  : <>→ <span className="a-hl uppercase">{feed.kind}</span> −{Math.round(feed.dmg)}</>}
              </span>
            )}
          </div>
        </div>

        <div className="mt-9 flex flex-col sm:flex-row items-center justify-center gap-5">
          <button type="button" className="a-btn a-btn-red a-btn-lg" onClick={onEnter}>⚔ Enter the Arena</button>
          <button type="button" className="a-btn" onClick={onPractice}>Practice vs CPU</button>
        </div>
        {trophies > 0 && <p className="mt-4 a-muted">Welcome back{name ? `, ${name}` : ""}. You've got {trophies} 🏆.</p>}
      </section>

      {/* At a glance */}
      <section className="max-w-5xl mx-auto px-5 mt-20 grid grid-cols-2 md:grid-cols-4 gap-5" aria-label="At a glance">
        {[
          { n: `${SPORTS.length}`, l: "sports", s: "boxing · kung fu · fencing · archery" },
          { n: `${ARENAS.length}`, l: "arenas", s: "climb with trophies" },
          { n: "1v1", l: "live online", s: "or duel a friend" },
          { n: "0", l: "sign-ups", s: "pick a name, fight" },
        ].map((x, i) => (
          <div key={x.l} className={`a-sticky p-4 text-center ${i % 2 ? "a-tilt-r" : "a-tilt-l"}`}>
            <div className="a-display text-4xl text-[var(--red)]">{x.n}</div>
            <div className="text-xl"><b>{x.l}</b></div>
            <div className="a-muted text-base">{x.s}</div>
          </div>
        ))}
      </section>

      {/* Sports */}
      <section id="sports" className="max-w-6xl mx-auto px-5 mt-24 scroll-mt-8">
        <h2 className="a-display text-4xl md:text-5xl text-center">Pick your <span className="a-hl">sport</span></h2>
        <p className="text-center a-muted text-xl mt-3">Same rules, different swagger. Choose in the lobby; online, the venue follows whoever waited longest.</p>
        <div className="mt-10 grid sm:grid-cols-2 lg:grid-cols-4 gap-6">
          {SPORTS.map((sp, i) => <SportCard key={sp.id} sport={sp} tilt={["", "a-tilt-r", "a-tilt-l", "a-tilt-r"][i % 4]!} />)}
        </div>
      </section>

      {/* Rules */}
      <section id="facts" className="max-w-6xl mx-auto px-5 mt-24 scroll-mt-8">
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
      <section id="how" className="max-w-6xl mx-auto px-5 mt-24 scroll-mt-8">
        <h2 className="a-display text-4xl md:text-5xl text-center">How a bout goes down</h2>
        <ol className="mt-12 grid sm:grid-cols-2 lg:grid-cols-4 gap-10 list-none p-0">
          {[
            { t: "Pick your fighter", d: "A name, an ink colour, a sport, a fighting style and a line of trash talk." },
            { t: "Find a rival", d: "Matched with a real player near your level, or an arena CPU if the gym is empty." },
            { t: "Or duel a friend", d: "Send a private link. The bell rings the moment they accept." },
            { t: "Type to strike", d: "Words appear under the ring. Type them clean and fast and watch your fighter go to work." },
          ].map((s, i) => (
            <li key={s.t}>
              <div className="a-display text-7xl text-[var(--red)] opacity-90 leading-none">{i + 1}</div>
              <h3 className="a-display text-2xl mt-2"><span className="a-hl">{s.t}</span></h3>
              <p className="text-lg mt-2 a-muted">{s.d}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* Arena ladder + leaderboard teaser */}
      <section id="ladder" className="max-w-6xl mx-auto px-5 mt-24 scroll-mt-8 grid lg:grid-cols-[1.3fr_1fr] gap-10 items-start">
        <div className="min-w-0">
          <h2 className="a-display text-4xl md:text-5xl">Climb {ARENAS.length} arenas</h2>
          <p className="a-muted text-xl mt-3">+30 🏆 for a win (+6 more for a K.O.), −18 for a loss. Each arena's CPUs fight harder.</p>
          <div className="mt-8 flex flex-col-reverse gap-3">
            {ARENAS.map((a, i) => {
              const mine = trophies >= a.min && (ARENAS[i + 1] ? trophies < ARENAS[i + 1]!.min : true);
              return (
                <div
                  key={a.id}
                  className={`a-card a-card-flat flex items-center gap-4 px-5 py-3 ${mine ? "ring-4 ring-[var(--hl)]" : ""}`}
                  style={{ marginLeft: `${i * 2}%`, marginRight: `${(ARENAS.length - 1 - i) * 2}%`, background: `${a.accent}14` }}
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
        </div>
        <div className="min-w-0 lg:sticky lg:top-6"><LeaderboardTeaser onEnter={onEnter} /></div>
      </section>

      {/* FAQ */}
      <section id="faq" className="max-w-3xl mx-auto px-5 mt-24 scroll-mt-8">
        <h2 className="a-display text-4xl md:text-5xl text-center">Questions from the cheap seats</h2>
        <div className="mt-8 flex flex-col gap-3">
          {FAQ.map((f) => (
            <details key={f.q} className="a-card a-card-flat p-4 group">
              <summary className="a-display text-xl cursor-pointer list-none flex items-center justify-between gap-3">
                {f.q}<span className="transition-transform group-open:rotate-45 text-2xl" aria-hidden>+</span>
              </summary>
              <p className="mt-2 text-lg a-muted">{f.a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* Final CTA */}
      <section className="max-w-4xl mx-auto px-5 mt-24 mb-10 text-center">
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
