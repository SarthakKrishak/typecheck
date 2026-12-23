import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArenaCanvas } from "../components/ArenaCanvas";
import { ArenaScene } from "../render/scene";
import {
  ARENAS, HEAVY_AT, MAX_HP, MISS_SELF_DAMAGE, ROUND_SECONDS, SPECIAL_EVERY, SPORTS, wordAttack,
  type AttackKind, type Sport,
} from "../game/rules";
import { fightWords } from "../net/matchmaking";
import { LiveBadge } from "../components/Leaderboard";
import { houseFighters } from "../net/leaderboard";
import { useBoard } from "../net/useBoard";
import { useArenaStore } from "../store/useArenaStore";
import { CreatorCredit, HpBar, Logo, SportIcon, TrophyIcon } from "../components/ui";
import { lite } from "../lib/color";

const RED = "#e63946", BLUE = "#1d4ed8";

type Feed = { by: "L" | "R"; word: string; kind: AttackKind | "miss"; dmg: number; id: number; you?: boolean };

/** Exhibition bout for the hero. The visitor can take over the red corner by typing. */
function useDemoFight(scene: ArenaScene, on: boolean) {
  const [{ hp, feed }, setBout] = useState<{ hp: { L: number; R: number }; feed: Feed | null }>({ hp: { L: MAX_HP, R: MAX_HP }, feed: null });
  const hpRef = useRef({ L: MAX_HP, R: MAX_HP });
  const combo = useRef({ L: 0, R: 0 });
  const n = useRef(0);
  const youUntil = useRef(0); // while the visitor is typing, red is theirs
  const words = useMemo(() => fightWords(400), []);

  const land = useCallback((by: "L" | "R", word: string, you = false) => {
    const h = hpRef.current;
    if (h.L <= 0 || h.R <= 0) return;
    const other = by === "L" ? "R" : "L";
    combo.current[by]++;
    const a = wordAttack(word, combo.current[by], by === "L" ? "brawler" : "heavy", n.current++);
    const dmg = a.dmg * 1.6; // exhibition pacing: quicker K.O.s
    h[other] = Math.max(0, h[other] - dmg);
    scene.attack(by, a.kind, dmg, a.heavy, { ko: h[other] <= 0 });
    setBout({ hp: { ...h }, feed: { by, word, kind: a.kind, dmg, id: n.current, you } });
  }, [scene]);

  const trip = useCallback((by: "L" | "R", word: string, you = false) => {
    const h = hpRef.current;
    if (h.L <= 0 || h.R <= 0) return;
    combo.current[by] = 0;
    h[by] = Math.max(0, h[by] - MISS_SELF_DAMAGE);
    scene.stumble(by, MISS_SELF_DAMAGE, { ko: h[by] <= 0 });
    setBout({ hp: { ...h }, feed: { by, word, kind: "miss", dmg: MISS_SELF_DAMAGE, id: ++n.current, you } });
  }, [scene]);

  useEffect(() => {
    if (!on) return;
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
          setBout({ hp: { L: MAX_HP, R: MAX_HP }, feed: null });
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
  }, [scene, words, land, trip, on]);

  const player = useCallback((word: string, ok: boolean) => {
    youUntil.current = performance.now() + 5000;
    if (ok) land("L", word, true); else trip("L", word, true);
  }, [land, trip]);

  return { hp, feed, player };
}

/** The "type to try it" strip under the hero ring. */
function TryIt({ onWord }: { onWord: (word: string, ok: boolean) => void }) {
  const [words] = useState(() => fightWords(300));
  const [idx, setIdx] = useState(0);
  const [typed, setTyped] = useState("");
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const word = words[idx % words.length]!;
  const onChange = (raw: string) => {
    const v = raw.toLowerCase(); // Caps Lock isn't a typo
    if (/\s/.test(v)) {
      const t = v.trim();
      if (t) { onWord(word, t === word); setIdx((i) => i + 1); }
      setTyped("");
      return;
    }
    setTyped(v.slice(0, word.length + 6));
  };
  return (
    <div className="a-typebox text-left" onMouseDown={(e) => { e.preventDefault(); ref.current?.focus({ preventScroll: true }); }}>
      <input
        ref={ref}
        className="a-hidden-input"
        aria-label="Try it: type the highlighted word, then press space to strike"
        value={typed}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onPaste={(e) => e.preventDefault()}
        autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
      />
      <div className="a-words" aria-hidden>
        <span className="a-word current">
          {[...word].map((ch, i) => (
            <span key={i} className={`a-ch ${typed[i] == null ? (i === typed.length && focused ? "a-cur" : "") : typed[i] === ch ? "ok" : "bad"}`}>{ch}</span>
          ))}
          {typed.length > word.length && <span className="a-ch extra">{typed.slice(word.length)}</span>}
        </span>
        {words.slice(idx + 1, idx + 7).map((w, i) => <span key={idx + i} className="a-word">{w}</span>)}
      </div>
      <p className="text-sm a-muted">
        {focused ? "Type the word, then space: the fighter on the left strikes." : "Try it now: click here, and the fight comes alive as you type."}
      </p>
    </div>
  );
}

const RULES = [
  { n: "1", title: "One word, one strike", body: "Type a word cleanly, press space, and your fighter throws. Longer words hit harder." },
  { n: `${SPECIAL_EVERY}`, title: "In a row unleashes a special", body: `From ${HEAVY_AT} clean words in a row every strike lands heavier. Every ${SPECIAL_EVERY}th is a special at 2.5 times the damage.` },
  { n: `−${MISS_SELF_DAMAGE}`, title: "Health for every misspelled word", body: "You stumble and pay for it. Any wrong key also ends your run of clean words." },
  { n: `${ROUND_SECONDS}`, title: "Seconds on the clock", body: "Knock the other fighter out, or have more health left when the bell rings." },
];

const FAQ = [
  { q: "Is it really free?", a: "Yes. No ads, no account, nothing to buy." },
  { q: "Do I need to sign up?", a: "No. Your fighter and stats are saved in this browser. Clearing your site data resets them." },
  { q: "How does online matchmaking work?", a: "“Find an opponent” looks for a real player for up to 30 seconds, preferring someone near your trophy count. If nobody shows up, a CPU fighter from your arena steps in, and it's always labelled CPU. You can also skip straight to the CPU." },
  { q: "Can I fight my friends?", a: "Yes. “Duel a friend” gives you a private link. The bout starts when they open it and accept. Friendly duels don't change trophies, and you can rematch with one click." },
  { q: "Are the sports different to play?", a: "They look, move and sound different, but the damage rules are identical, so it's always a fair fight." },
  { q: "How is damage calculated?", a: `A clean word deals 1 + 0.35 × its letters. From ${HEAVY_AT} clean words in a row hits become heavy (×1.5), and every ${SPECIAL_EVERY}th is a special (×2.5). A misspelled word costs you ${MISS_SELF_DAMAGE} health.` },
  { q: "Does it work on a phone?", a: "Yes, with the on-screen keyboard, though a real keyboard is where the knockouts happen. The first visit downloads a few megabytes of fighters and arenas; after that they're stored on your device." },
];

function LeaderboardTeaser({ onEnter }: { onEnter: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const { board, live, changed } = useBoard("all", root);
  const real = board?.players ?? [];
  const rows = (real.length < 5 ? [...real, ...houseFighters(0)].sort((a, b) => b.trophies - a.trophies) : real).slice(0, 5);
  return (
    <div ref={root} className="a-card p-5 md:p-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h3 className="a-display text-2xl flex items-center gap-2">Top fighters</h3>
        {live && <LiveBadge />}
      </div>
      <ol className="mt-3 list-none p-0 m-0">
        {rows.map((p, i) => (
          <li key={p.pid === changed ? `${p.pid}:${p.played}` : p.pid} className={`${p.pid === changed ? "a-row-flash " : ""}flex items-center gap-3 py-2 border-b border-[var(--line)] last:border-0 text-lg`}>
            <span className="a-display a-num a-muted w-6">{i + 1}</span>
            <span className="w-1.5 h-6 shrink-0" style={{ background: p.color }} aria-hidden />
            <span className="flex-1 truncate">{p.name}{p.cpu && <span className="a-badge ml-2 align-middle">CPU</span>}</span>
            <span className="a-display a-num flex items-center gap-1">{p.trophies}<TrophyIcon className="w-4 h-4" /></span>
          </li>
        ))}
      </ol>
      <button type="button" className="a-btn a-btn-sm mt-4" onClick={onEnter}>Take a place on it</button>
    </div>
  );
}

/** Once the page is idle, fetch the game's code so "Enter the arena" answers at once. Nothing runs yet. */
function useHeadStart() {
  useEffect(() => {
    const c = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (c?.saveData || /2g/.test(c?.effectiveType ?? "")) return;
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 1));
    const t = window.setTimeout(() => idle(() => { void import("../stage/stage").then((m) => m.fetchAhead()).catch(() => {}); }), 2500);
    return () => window.clearTimeout(t);
  }, []);
}

export function Home({ onEnter, onPractice }: { onEnter: () => void; onPractice: () => void }) {
  // The page opens on a photograph; the live bout starts when the visitor asks for it.
  const [on, setOn] = useState(false);
  const start = useCallback(() => setOn(true), []);
  useHeadStart();
  const [sport, setSport] = useState<Sport>("boxing");
  const hero = useRef<HTMLElement>(null);
  const copy = useRef<HTMLDivElement>(null);
  const [scene] = useState(() => {
    const s = new ArenaScene({ leftColor: RED, rightColor: BLUE });
    s.tier = 4; s.venueAccent = "#b45309";
    s.setStyles("brawler", "heavy");
    return s;
  });
  useEffect(() => { scene.setSport(sport); }, [scene, sport]);
  // Keep the fighters clear of the headline: beside it on wide screens, above it on narrow ones.
  useEffect(() => {
    const el = hero.current!;
    const fit = () => { const wide = el.clientWidth >= 1024; scene.keepClear(wide ? { top: 0.12, right: 0, bottom: 0.17, left: sport === "archery" ? 0.43 : 0.36 } : { top: 0.13, right: 0, bottom: Math.min(0.68, copy.current!.offsetHeight / el.clientHeight), left: 0 }); };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [scene, sport]);
  const { hp, feed, player } = useDemoFight(scene, on);
  const name = useArenaStore((s) => s.profile.name);
  const trophies = useArenaStore((s) => s.career.trophies);

  return (
    <div className="a-enter">
      {/* Hero: a live exhibition bout the visitor can take over */}
      <section ref={hero} className="relative h-svh min-h-[680px] max-h-[1200px] flex flex-col overflow-hidden">
        <ArenaCanvas scene={scene} fill hold={!on} still="/stills/hero.webp" label={`Two athletes in a ${sport} bout in front of a crowd`} />
        <div className="absolute inset-0 pointer-events-none bg-gradient-to-t from-[#0a0b0d] via-transparent to-black/60" />
        <div className="absolute inset-0 pointer-events-none hidden lg:block bg-gradient-to-r from-black/85 via-black/45 via-35% to-transparent to-60%" />

        <header className="relative z-10 w-full max-w-[1360px] mx-auto px-5 md:px-8 pt-4 flex items-center justify-between gap-4">
          <Logo />
          <nav className="hidden md:flex items-center gap-7" aria-label="Sections">
            <a className="hover:underline underline-offset-4" href="#sports">Sports</a>
            <a className="hover:underline underline-offset-4" href="#rules">Rules</a>
            <a className="hover:underline underline-offset-4" href="#ladder">Arenas</a>
            <a className="hover:underline underline-offset-4" href="#faq">Questions</a>
          </nav>
          <button type="button" className="a-btn a-btn-sm" onClick={onEnter}>Enter the arena</button>
        </header>

        <div className={`relative z-10 w-full max-w-[1360px] mx-auto px-5 md:px-8 mt-3 lg:pl-[40%] grid grid-cols-2 gap-6 pointer-events-none transition-opacity duration-500 ${on ? "" : "opacity-0"}`} aria-hidden>
          <div><div className="a-hud-name mb-1" style={{ color: lite(RED) }}>{name || "You"}</div><HpBar hp={hp.L} color={RED} dir="ltr" /></div>
          <div className="text-right"><div className="a-hud-name mb-1" style={{ color: lite(BLUE) }}>Rival</div><HpBar hp={hp.R} color={BLUE} dir="rtl" /></div>
        </div>

        <div className="relative z-10 w-full max-w-[1360px] mx-auto px-5 md:px-8 mt-auto pb-3 md:pb-5" ref={copy}>
          <div className="lg:max-w-[34rem]">
            <h1 className="a-title text-[clamp(2.7rem,6.4vw,6.2rem)]">Your keyboard is your fist.</h1>
            <p className="mt-2 md:mt-4 text-lg leading-snug md:text-xl md:leading-normal text-[#d5d7dc] max-w-[31rem]">
              Every word you type lands a strike. Every typo costs you. <span className="max-sm:hidden">Out-type real rivals at boxing, kung fu, fencing and archery.</span>
            </p>
            <div className="mt-4 md:mt-6 flex flex-wrap items-center gap-2 md:gap-3">
              <button type="button" className="a-btn a-btn-red a-btn-lg max-sm:!px-4 max-sm:!text-lg" onClick={onEnter}>Enter the arena</button>
              <button type="button" className="a-btn a-btn-lg a-btn-ghost max-sm:!px-4 max-sm:!text-lg" onClick={onPractice}>Quick fight vs CPU</button>
            </div>
            {trophies > 0 && <p className="mt-3 text-[#d5d7dc]">Welcome back{name ? `, ${name}` : ""}. You have {trophies} trophies.</p>}
          </div>
          <div className="mt-4 md:mt-6 grid gap-3 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_auto] items-center" onFocusCapture={start}>
            <TryIt onWord={player} />
            <div className="flex gap-2 flex-wrap" role="group" aria-label="Exhibition sport">
              {SPORTS.map((sp) => (
                <button key={sp.id} type="button" className="a-chip !px-2.5 flex items-center gap-1.5 bg-black/40" aria-pressed={on && sport === sp.id} onClick={() => { setSport(sp.id); start(); }}>
                  <SportIcon sport={sp.id} className="w-5 h-5" /><span className="max-sm:sr-only">{sp.label}</span>
                </button>
              ))}
            </div>
          </div>
          <p className="mt-2 h-6 text-base text-[#c9cbd1] truncate" aria-live="off">
            {feed && <span key={feed.id} className="a-enter">
              <span style={{ color: lite(feed.by === "L" ? RED : BLUE) }}>{feed.you ? "You" : feed.by === "L" ? "Left" : "Right"}</span> typed “{feed.word}”: {feed.kind === "miss" ? `a typo, −${MISS_SELF_DAMAGE}` : `${feed.kind}, −${Math.round(feed.dmg)}`}
            </span>}
          </p>
        </div>
      </section>

      {/* Sports */}
      <section id="sports" className="max-w-[1360px] mx-auto px-5 md:px-8 pt-24 scroll-mt-4">
        <h2 className="a-title text-5xl md:text-6xl">Four sports, one weapon</h2>
        <p className="a-muted text-lg mt-3 max-w-2xl">Pick yours in the lobby. The moves were recorded from real people; the rules are the same in all four.</p>
        <div className="mt-8 grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {SPORTS.map((sp) => (
            <figure key={sp.id} className="a-photo m-0 aspect-[4/5] rounded-[4px]">
              <img src={`/stills/${sp.id}.webp`} width={640} height={800} loading="lazy" decoding="async" alt={`${sp.label} bout`} />
              <figcaption className="p-5">
                <h3 className="a-title text-3xl">{sp.label}</h3>
                <p className="mt-1.5 text-[#d5d7dc]">{sp.blurb}</p>
              </figcaption>
            </figure>
          ))}
        </div>
      </section>

      {/* Rules */}
      <section id="rules" className="max-w-[1360px] mx-auto px-5 md:px-8 pt-28 scroll-mt-4 grid lg:grid-cols-[1fr_1.7fr] gap-x-16 gap-y-8">
        <div>
          <h2 className="a-title text-5xl md:text-6xl">The rules of the ring</h2>
          <p className="a-muted text-lg mt-3">You'll know them after one round.</p>
        </div>
        <dl className="m-0">
          {RULES.map((r) => (
            <div key={r.title} className="grid grid-cols-[6.5rem_1fr] md:grid-cols-[9rem_1fr] gap-x-6 items-start py-5 border-t border-[var(--line)]">
              <dt className="a-title a-num text-5xl md:text-6xl" aria-hidden>{r.n}</dt>
              <dd className="m-0"><h3 className="a-display text-2xl">{r.title}</h3><p className="mt-1 a-muted text-lg max-w-xl">{r.body}</p></dd>
            </div>
          ))}
        </dl>
      </section>

      {/* Ways to play */}
      <section className="mt-28 relative overflow-hidden border-y border-[var(--line)]" aria-label="Ways to fight">
        <img src="/stills/walk.webp" alt="" width={1600} height={900} loading="lazy" decoding="async" className="absolute inset-0 w-full h-full object-cover" />
        <div className="absolute inset-0 bg-gradient-to-r from-[#0a0b0d] via-[#0a0b0d]/75 via-45% to-[#0a0b0d]/20" />
        <div className="relative max-w-[1360px] mx-auto px-5 md:px-8 py-20">
          <h2 className="a-title text-5xl md:text-6xl max-w-xl">Walk out, face off, start typing</h2>
          <div className="mt-8 max-w-xl flex flex-col gap-6 text-lg">
            {[
              { t: "Ranked", d: "Matched with a real player near your level, for trophies. A CPU steps in if nobody is around." },
              { t: "Duel a friend", d: "Send a private link. The entrances start the moment they accept." },
              { t: "Tag team, 2 v 2", d: "Two bouts, two corners. Your partner fights while you watch from ringside, then you swap." },
            ].map((x) => <div key={x.t}><h3 className="a-display text-2xl">{x.t}</h3><p className="text-[#c9cbd1]">{x.d}</p></div>)}
          </div>
        </div>
      </section>

      {/* Arena ladder + leaderboard teaser */}
      <section id="ladder" className="max-w-[1360px] mx-auto px-5 md:px-8 pt-28 scroll-mt-4 grid lg:grid-cols-[1.5fr_1fr] gap-12 items-start">
        <div className="min-w-0">
          <h2 className="a-title text-5xl md:text-6xl">Climb {ARENAS.length} arenas</h2>
          <p className="a-muted text-lg mt-3">A win earns 30 trophies, 36 by knockout. A loss costs 18. The house fighters get faster in every arena.</p>
          <ol className="mt-8 list-none p-0 m-0 flex flex-col-reverse">
            {ARENAS.map((a, i) => {
              const mine = trophies >= a.min && (ARENAS[i + 1] ? trophies < ARENAS[i + 1]!.min : true);
              return (
                <li key={a.id} className={`grid grid-cols-[1fr_auto] items-center gap-4 px-4 py-3.5 border-t border-[var(--line)] ${mine ? "a-you" : ""}`}>
                  <div className="min-w-0">
                    <div className="a-display text-2xl">{a.name}{mine && <span className="a-badge a-badge-gold ml-3 align-middle">You are here</span>}</div>
                    <div className="a-muted">{a.blurb}</div>
                  </div>
                  <span className="a-display a-num text-xl flex items-center gap-1.5"><TrophyIcon className="w-5 h-5" />{a.min}+</span>
                </li>
              );
            })}
          </ol>
        </div>
        <div className="min-w-0 lg:sticky lg:top-6"><LeaderboardTeaser onEnter={onEnter} /></div>
      </section>

      {/* FAQ */}
      <section id="faq" className="max-w-[1360px] mx-auto px-5 md:px-8 pt-28 scroll-mt-4 grid lg:grid-cols-[1fr_1.7fr] gap-x-16 gap-y-8">
        <h2 className="a-title text-5xl md:text-6xl">Questions</h2>
        <div>
          {FAQ.map((f) => (
            <details key={f.q} className="border-t border-[var(--line)] group">
              <summary className="a-display text-xl py-4 cursor-pointer list-none flex items-center justify-between gap-3">
                {f.q}<span className="transition-transform group-open:rotate-45 text-2xl a-muted" aria-hidden>+</span>
              </summary>
              <p className="pb-5 text-lg a-muted max-w-2xl">{f.a}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="max-w-[1360px] mx-auto px-5 md:px-8 py-28 text-center">
        <h2 className="a-title text-6xl md:text-8xl">The crowd is waiting.</h2>
        <button type="button" className="a-btn a-btn-red a-btn-lg mt-8" onClick={onEnter}>Enter the arena</button>
      </section>

      <footer className="border-t border-[var(--line)]">
        <div className="max-w-[1360px] mx-auto px-5 md:px-8 py-8 flex flex-col md:flex-row justify-between gap-3 a-muted">
          <CreatorCredit />
          <a className="a-link" href="/credits.txt">Athletes, movement and venue credits</a>
        </div>
      </footer>
    </div>
  );
}
