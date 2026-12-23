import { memo, useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArenaCanvas } from "../components/ArenaCanvas";
import type { ArenaScene } from "../render/scene";
import { BotTypist, FightEngine } from "../game/fight";
import { arenaFor, MAX_HP, ROUND_SECONDS, type FightStyle, type Side } from "../game/rules";
import { COUNTDOWN_MS, type MatchTicket } from "../net/matchmaking";
import { useArenaStore, type FighterProfile } from "../store/useArenaStore";
import { submitStats } from "../net/leaderboard";
import { ArenaProgress, CareerGrid, HpBar, SoundMixer, Stat, TrophyIcon } from "../components/ui";
import { lite } from "../lib/color";
import {
  crowdAmbience, crowdLevel, sfxArrowHit, sfxBell, sfxBowRelease, sfxCheer, sfxDrum, sfxKeyMiss, sfxKnockdown, sfxPunch, sfxStumble, sfxTouch, sfxWhoosh,
} from "../lib/sfx";

type Phase = "countdown" | "fight" | "over";
type Final = {
  winner: Side | null;
  reason: "ko" | "time" | "forfeit" | "nocontest";
  wpm: number; accuracy: number; damage: number; maxCombo: number; cleanWords: number;
  oppWpm: number; oppDamage: number;
  delta: number; promoted: boolean; demoted: boolean; trophiesAfter: number;
};

/** What the ticking clock shows. Set only when it changes, about once a second. */
type Clock = { left: number; label: string | null; wpm: number; intro: boolean };

/** Phones only open their keyboard on a tap, so ask for one before the bell. */
const TOUCH = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

export type ExitTo = "home" | "lobby" | "again";

/** A tag-team partner waiting at ringside. */
export type BenchInfo = { name: string; color: string; style: FightStyle };

/**
 * One bout of a tag-team match. The team screen owns the match; Fight plays
 * the bout exactly like a 1v1 (same engine, scene and typing) and the team
 * screen layers its scoreboard and bout cards on top.
 */
export type TagBout = {
  /** Not fighting this bout: watching a teammate live from ringside. */
  spectator: boolean;
  /** Team scoreboard above the HUD. */
  header: ReactNode;
  /** Entrances before the bout. */
  intro: ReactNode;
  /** Bout result card over the ring. */
  overlay: ReactNode;
  /** Replaces the typing strip while spectating. */
  watching: ReactNode;
  /** Concede this bout (the team match goes on). */
  onForfeit: () => void;
};

export function Fight({
  scene, match, me, ranked, duel = false, onExit, tag,
}: {
  scene: ArenaScene; match: MatchTicket; me: FighterProfile; ranked: boolean; duel?: boolean; onExit: (to: ExitTo) => void;
  /** Tag-team bout (2v2). `me` is then the left-hand fighter: you, or your partner while spectating. */
  tag?: TagBout;
}) {
  const { opponent, words, startsAt, link, sport } = match;
  // Stable flags only: `tag` itself is a new object on every parent render.
  const spectator = !!tag?.spectator;
  const tagged = !!tag;
  const recordMatch = useArenaStore((s) => s.recordMatch);
  const career = useArenaStore((s) => s.career);

  const [, bump] = useState(0);
  // The engine is a long-lived mutable object; `change` re-renders the HUD.
  const [engine] = useState(() => new FightEngine({
    words,
    style: me.style,
    events: {
      attack: (by, kind, dmg, heavy, ko) => scene.attack(by, kind, dmg, heavy, { ko }),
      stumble: (by, dmg, ko) => scene.stumble(by, dmg, { ko }),
      flinch: (by) => scene.flinch(by),
      change: () => bump((n) => n + 1),
    },
  }));
  const botRef = useRef<BotTypist | null>(null);

  const [phase, setPhase] = useState<Phase>("countdown");
  const [clock, setClock] = useState<Clock>(() => ({ left: ROUND_SECONDS, label: null, wpm: 0, intro: startsAt - performance.now() > COUNTDOWN_MS + 200 }));
  const [typed, setTyped] = useState("");
  const [focused, setFocused] = useState(!TOUCH);
  /** Set once the K.O. / decision has played out: shows the result card. */
  const [final, setFinal] = useState<Final | null>(null);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);
  const timers = useRef<number[]>([]);

  /* ── Sound hooks on the scene ───────────────────────────── */
  useEffect(() => {
    scene.onRelease = ({ heavy, kind }) => sfxBowRelease(heavy || kind === "special");
    scene.onImpact = ({ heavy, ko, kind }) => {
      const weight = kind === "special" || ko ? "special" : heavy ? "heavy" : "light";
      if (scene.sport === "fencing") sfxTouch(heavy || ko || kind === "special");
      else if (scene.sport === "archery") sfxArrowHit(weight);
      else sfxPunch(weight);
      if (ko) {
        // Body hits the canvas when the fall animation lands (~0.6s).
        timers.current.push(window.setTimeout(sfxKnockdown, 560));
        sfxCheer(1);
      } else if (kind === "special") sfxCheer(0.85);
      else if (heavy) sfxCheer(0.35);
    };
    scene.onStumble = () => sfxStumble();
    return () => { scene.onImpact = undefined; scene.onStumble = undefined; scene.onRelease = undefined; };
  }, [scene]);

  /* ── Finish the bout (exactly once) ─────────────────────── */
  const finalize = useCallback((winner: Side | null, reason: Final["reason"]) => {
    if (doneRef.current) return;
    doneRef.current = true;
    setPhase("over");
    const e = engine;
    if (reason !== "ko" || !e.localKo) scene.decision(winner);
    sfxBell(3);
    sfxCheer(1);
    // Let the crowd roar a while, then settle down and leave.
    timers.current.push(window.setTimeout(() => crowdLevel(0.05), 3000));
    timers.current.push(window.setTimeout(() => crowdAmbience(false), 9000));
    let rec = { delta: 0, promoted: false, demoted: false, after: useArenaStore.getState().career.trophies };
    // A spectator only watched: nothing of theirs to record.
    if (reason !== "nocontest" && !spectator) {
      rec = recordMatch({
        outcome: winner === "L" ? "win" : winner === "R" ? "loss" : "draw",
        ko: reason === "ko",
        ranked,
        opponent: opponent.name,
        opponentIsBot: opponent.isBot,
        wpm: e.wpm(),
        accuracy: e.accuracy(),
        damage: Math.min(MAX_HP, e.me.dealt),
        maxCombo: e.maxCombo,
      });
      if (ranked) submitStats(0);
    }
    const result: Final = {
      winner, reason,
      wpm: e.wpm(), accuracy: e.accuracy(), damage: Math.min(MAX_HP, e.me.dealt), maxCombo: e.maxCombo, cleanWords: e.cleanWords,
      oppWpm: e.opp.wpm, oppDamage: Math.min(MAX_HP, e.opp.dealt),
      delta: rec.delta, promoted: rec.promoted, demoted: rec.demoted, trophiesAfter: rec.after,
    };
    // Only a forfeit of our own closes the link here (that IS the forfeit).
    // Any other ending leaves it open: the app shell closes it when we leave
    // the screen. Closing early would turn a bout the referee hasn't ruled on
    // yet (local KO / time-up fallback) into a forfeit loss.
    if (reason === "forfeit" && winner === "R") link?.close();
    // Tag team: the team screen shows its own bout card.
    if (!tagged) timers.current.push(window.setTimeout(() => setFinal(result), reason === "ko" ? 2300 : 1600));
  }, [engine, scene, recordMatch, ranked, opponent, link, spectator, tagged]);

  /* ── Networking / CPU wiring ────────────────────────────── */
  useEffect(() => {
    if (link) {
      if (spectator) link.onLeft = (s) => engine.applySide("L", s);
      else engine.publish = (s) => link.send(s);
      link.onOpp = (s) => engine.applyOpp(s);
      link.onOver = (o) => finalize(o.winner === "you" ? "L" : o.winner === "opp" ? "R" : null, o.reason);
      link.onDrop = () => finalize(null, "nocontest");
    } else {
      const bot = new BotTypist({
        words,
        wpm: opponent.bot?.wpm ?? 40,
        accuracy: opponent.bot?.accuracy ?? 0.93,
        style: opponent.style,
      });
      bot.onSnapshot = (s) => engine.applyOpp(s);
      botRef.current = bot;
    }
    return () => {
      engine.publish = undefined;
      if (link) { link.onOpp = null; link.onOver = null; link.onDrop = null; link.onLeft = null; }
    };
  }, [link, engine, words, opponent, finalize, spectator]);

  // Leaving the screen mid-bout = forfeit (closing the link tells the server).
  // The app shell owns the network link (closing it here would forfeit under
  // React StrictMode's mount→unmount→mount); we only tidy up sound + timers.
  useEffect(() => () => { crowdAmbience(false); timers.current.forEach((x) => window.clearTimeout(x)); }, []);

  /* ── Main clock ─────────────────────────────────────────── */
  useEffect(() => {
    let started = false;
    let lastBeat = 0;
    let lastCount = 0;
    let koAt = 0;
    crowdAmbience(true);
    const id = window.setInterval(() => {
      if (doneRef.current) return;
      const early = link?.early;
      if (early === "drop") link?.onDrop?.();
      else if (early) link?.onOver?.(early);
      if (doneRef.current) return;

      const n = performance.now();
      const toStart = startsAt - n;
      const count = toStart > 2400 ? 3 : toStart > 1200 ? 2 : toStart > 0 ? 1 : 0;
      const intro = toStart > COUNTDOWN_MS + 200;
      if (!intro && scene.introMs) scene.endIntro();
      const next: Clock = {
        intro,
        left: Math.min(ROUND_SECONDS, Math.max(0, Math.ceil(ROUND_SECONDS + toStart / 1000))),
        label: intro ? null : count ? String(count) : toStart > -900 ? "Fight!" : null,
        wpm: 0,
      };
      setClock((c) => {
        if (c.left === next.left && c.label === next.label && c.intro === next.intro) return c;
        return { ...next, wpm: started ? engine.wpm(n) : 0 };
      });
      // 3-2-1 drum hits, then the bell.
      if (count && count !== lastCount && toStart < 3600) { lastCount = count; sfxDrum(count === 1); }
      if (toStart > 0) return;
      if (!started) {
        started = true;
        engine.start(startsAt);
        botRef.current?.start(startsAt);
        setPhase("fight");
        sfxBell(1);
        if (!TOUCH) inputRef.current?.focus();
      }
      botRef.current?.tick(n);
      crowdLevel(scene.excitement);
      if (link && !spectator && n - lastBeat > 1500) { lastBeat = n; engine.pushMe(); }
      if (engine.localKo) {
        koAt ||= n;
        // Local CPU bouts end here; refereed bouts wait for the server's
        // ruling, with a generous fallback in case it never arrives.
        if (n - koAt > (link ? 8000 : 400)) finalize(engine.localKo === "L" ? "R" : "L", "ko");
      } else if (-toStart / 1000 >= ROUND_SECONDS + (link ? 8 : 0)) {
        finalize(engine.leader(), "time");
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [startsAt, engine, scene, link, finalize, spectator]);

  /* ── Typing ─────────────────────────────────────────────── */
  const onInput = (raw: string) => {
    if (phase !== "fight" || engine.over) { setTyped(""); return; }
    // Every fight word is lowercase, so Caps Lock or a phone's auto-capital is
    // never a typo. Split on spaces: swipe keyboards and IMEs can deliver
    // "word " (or several words) in one event.
    const parts = raw.toLowerCase().split(/\s+/);
    const rest = parts.pop()!;
    let before = typed;
    const strokes = (word: string, now: string) => {
      for (let i = before.length; i < now.length; i++) {
        const ok = now[i] === word[i];
        engine.key(ok);
        if (!ok) sfxKeyMiss();
      }
    };
    for (const t of parts) {
      if (!t || engine.over) continue;
      const word = words[engine.results.length % words.length]!;
      strokes(word, t);
      engine.submit(word, t);
      // Archery has its own release sound (the bowstring), so skip the swish.
      if (t === word && sport !== "archery") sfxWhoosh();
      before = "";
    }
    if (engine.over) { setTyped(""); return; }
    const word = words[engine.results.length % words.length]!;
    const v = rest.slice(0, word.length + 8);
    strokes(word, v);
    setTyped(v);
  };

  // Any printable key refocuses the typing box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (phase === "over") {
        if (final && e.key === "Enter" && (e.target as HTMLElement)?.tagName !== "BUTTON") { e.preventDefault(); onExit("again"); }
        return;
      }
      if (!spectator && document.activeElement !== inputRef.current && e.key.length === 1) inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, final, onExit, spectator]);

  const forfeit = () => {
    if (!confirmQuit) { setConfirmQuit(true); timers.current.push(window.setTimeout(() => setConfirmQuit(false), 3000)); return; }
    if (tag) {
      // Tell the referee; the team match carries on with the next bout.
      if (!doneRef.current) { tag.onForfeit(); if (phase === "fight") finalize("R", "forfeit"); }
      return;
    }
    if (phase === "fight" && !doneRef.current) finalize("R", "forfeit");
    else onExit("lobby");
  };

  const idx = engine.results.length;

  /* ── Frame the fighters between the scoreboard and the words ── */
  const root = useRef<HTMLDivElement>(null), hud = useRef<HTMLDivElement>(null), deck = useRef<HTMLDivElement>(null);
  const docked = !!final && !tag;
  useEffect(() => {
    const measure = () => {
      const h = root.current?.clientHeight || 1, w = root.current?.clientWidth || 1, side = docked && w >= 1024;
      scene.keepClear({ top: (hud.current?.offsetHeight ?? 0) / h, bottom: docked && !side ? 0.55 : (deck.current?.offsetHeight ?? 0) / h, left: 0, right: side ? 480 / w : 0 });
    };
    measure();
    const ro = new ResizeObserver(measure);
    for (const el of [root.current, hud.current, deck.current]) if (el) ro.observe(el);
    return () => ro.disconnect();
  }, [scene, docked]);
  useVisibleHeight(root);

  return (
    <div ref={root} className="fixed inset-x-0 top-0 h-dvh overflow-hidden bg-black">
      <ArenaCanvas scene={scene} fill label={`${me.name} against ${opponent.name}`} />
      {clock.intro && tag ? tag.intro : null}

      {/* Scoreboard */}
      <div ref={hud} className={`absolute inset-x-0 top-0 z-10 px-3 md:px-8 pt-3 pb-5 bg-gradient-to-b from-black/85 to-transparent transition-opacity duration-300 ${clock.intro ? "opacity-0" : ""} ${docked ? "lg:pr-[512px]" : ""}`}>
        {tag?.header}
        <div className="mx-auto max-w-[1280px] grid grid-cols-[1fr_auto_1fr] items-end gap-3 md:gap-5">
          <div className="min-w-0">
            <div className="flex items-baseline justify-between gap-2 mb-1">
              <span className="a-hud-name" style={{ color: lite(me.color) }}>{me.name}</span>
              {engine.me.combo >= 2 && <span key={engine.me.combo} className="a-combo text-lg">{engine.me.combo} in a row</span>}
            </div>
            <HpBar hp={engine.hpL} color={me.color} dir="ltr" />
          </div>
          <div className={`a-timer ${clock.left <= 10 && phase === "fight" ? "urgent" : ""}`} aria-label={`${clock.left} seconds left`}>{clock.left}</div>
          <div className="min-w-0">
            <div className="flex items-baseline justify-between gap-2 mb-1 flex-row-reverse">
              <span className="a-hud-name" style={{ color: lite(opponent.color) }}>
                {opponent.name}{opponent.isBot && <span className="a-badge ml-2 align-middle">CPU</span>}
              </span>
              {engine.opp.combo >= 2 && <span key={engine.opp.combo} className="a-combo text-lg">{engine.opp.combo} in a row</span>}
            </div>
            <HpBar hp={engine.hpR} color={opponent.color} dir="rtl" />
          </div>
        </div>
      </div>

      {phase !== "over" && clock.label && (
        <div className="a-countdown"><span key={clock.label}>{clock.label}</span></div>
      )}
      {tag?.overlay}
      {final && !tag && (
        <ResultCard final={final} ranked={ranked} duel={duel} me={me} opponent={opponent.name} career={career} onExit={onExit} />
      )}

      {/* Words (spectators watch instead) */}
      <div ref={deck} className={`absolute inset-x-0 bottom-0 z-10 px-3 md:px-8 pb-3 pt-8 bg-gradient-to-t from-black/80 to-transparent transition-opacity duration-300 ${clock.intro || docked ? "opacity-0 pointer-events-none" : ""}`}>
        <div className="mx-auto max-w-[1100px] flex flex-col gap-2.5">
          {spectator ? tag?.watching : <div
            className={`a-typebox ${!focused && (phase === "fight" || (TOUCH && phase === "countdown")) ? "unfocused" : ""}`}
            data-hint={TOUCH ? "Tap here to open your keyboard" : "Click here or press any key to keep fighting"}
            onMouseDown={(e) => { e.preventDefault(); inputRef.current?.focus({ preventScroll: true }); }}
          >
            <input
              ref={inputRef}
              className="a-hidden-input"
              aria-label="Type the highlighted word, then press space to attack"
              value={typed}
              onChange={(e) => onInput(e.target.value)}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onPaste={(e) => e.preventDefault()}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={phase === "over"}
            />
            <WordStrip words={words} idx={idx} typed={typed} results={engine.results} waiting={phase === "countdown"} />
          </div>}

          <div className="flex items-center justify-between gap-3">
            <div className="flex gap-5 md:gap-8">
              {spectator ? <>
                <Stat value={engine.me.wpm} label={`${me.name}'s wpm`} />
                <Stat value={engine.opp.wpm} label={`${opponent.name}'s wpm`} />
              </> : <>
                <Stat value={clock.wpm} label="your wpm" />
                <Stat value={`${Math.round(engine.accuracy())}%`} label="accuracy" />
                <Stat value={engine.opp.wpm} label={`${opponent.isBot ? "CPU" : "their"} wpm`} />
              </>}
            </div>
            <div className="flex gap-2 items-center">
              <SoundMixer up />
              {phase !== "over" && !spectator && (
                <button type="button" className={`a-btn a-btn-sm ${confirmQuit ? "a-btn-red" : "a-btn-ghost"}`} onClick={forfeit}>
                  {confirmQuit ? (tag ? "Concede this bout?" : "Really forfeit?") : tag ? "Concede" : "Forfeit"}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Phone keyboards cover the page instead of resizing it: keep the bout in what is left. */
function useVisibleHeight(el: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv || !TOUCH) return;
    const fit = () => { if (el.current) { el.current.style.height = `${vv.height}px`; el.current.style.transform = `translateY(${vv.offsetTop}px)`; } };
    fit();
    vv.addEventListener("resize", fit); vv.addEventListener("scroll", fit);
    return () => { vv.removeEventListener("resize", fit); vv.removeEventListener("scroll", fit); };
  }, [el]);
}

const WordStrip = memo(function WordStrip({ words, idx, typed, results, waiting }: {
  words: string[]; idx: number; typed: string; results: readonly boolean[]; waiting: boolean;
}) {
  const from = Math.max(0, idx - 3);
  const to = idx + 9;
  const items = [];
  for (let i = from; i < to; i++) {
    const w = words[i % words.length]!;
    if (i < idx) {
      items.push(<span key={i} className={`a-word ${results[i] ? "done-ok" : "done-bad"}`}>{w}</span>);
    } else if (i === idx) {
      const chars = [];
      const n = Math.max(w.length, typed.length);
      for (let c = 0; c < n; c++) {
        const t = typed[c];
        const expected = w[c];
        let cls = "a-ch";
        if (t == null) cls += c === typed.length ? " a-cur" : "";
        else if (expected == null) cls += " extra";
        else cls += t === expected ? " ok" : " bad";
        chars.push(<span key={c} className={cls}>{expected ?? t}</span>);
      }
      if (typed.length >= w.length) chars.push(<span key="end" className="a-ch a-cur-end" aria-hidden />);
      items.push(<span key={i} className="a-word current" aria-current="true">{chars}</span>);
    } else {
      items.push(<span key={i} className="a-word">{w}</span>);
    }
  }
  return (
    <div>
      <div className="a-words" aria-live="off">{items}</div>
      <div className="mt-0.5 text-sm a-muted flex justify-between gap-3">
        <span>{waiting ? "Get ready. Type each word, then press space to strike." : "Space throws the strike. Clean words in a row hit harder."}</span>
        <span className="hidden sm:inline">Word {idx + 1}</span>
      </div>
    </div>
  );
});

function ResultCard({ final, ranked, duel, me, opponent, career, onExit }: {
  final: Final; ranked: boolean; duel: boolean; me: FighterProfile; opponent: string;
  career: ReturnType<typeof useArenaStore.getState>["career"]; onExit: (to: ExitTo) => void;
}) {
  const won = final.winner === "L";
  const lost = final.winner === "R";
  const headline = final.reason === "nocontest" ? "No contest" : won ? "You win" : lost ? "You lose" : "Draw";
  const how =
    final.reason === "nocontest" ? "The connection dropped. This bout doesn't count."
      : final.reason === "ko" ? (won ? `You knocked out ${opponent}.` : `${opponent} knocked you out.`)
        : final.reason === "forfeit" ? (won ? `${opponent} left the ring.` : "You threw in the towel.")
          : won ? "You won on points when the bell rang." : lost ? `${opponent} won on points.` : "Dead even on the scorecards.";
  const arena = arenaFor(final.trophiesAfter);
  const primaryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { primaryRef.current?.focus({ preventScroll: true }); }, []);

  return (
    <div className="absolute z-30 inset-x-0 bottom-0 max-h-[62%] lg:max-h-none lg:inset-y-0 lg:left-auto lg:w-[480px] overflow-y-auto a-enter bg-[rgba(12,13,16,0.94)] border-t lg:border-t-0 lg:border-l border-[var(--line)] flex" role="dialog" aria-modal="true" aria-labelledby="result-title">
      <div className="w-full m-auto p-5 md:p-8">
        <div>
          <h2 id="result-title" className="a-title text-6xl md:text-7xl" style={{ color: won ? "var(--green)" : lost ? "var(--red-text)" : "var(--text)" }}>
            {headline}
          </h2>
          <p className="text-lg mt-2">{how}</p>
          {ranked && final.reason !== "nocontest" && (
            <p className="mt-3 flex items-center gap-2 flex-wrap">
              <TrophyIcon className="w-7 h-7" />
              <span className={`a-display a-num text-3xl ${final.delta >= 0 ? "text-[var(--green)]" : "text-[var(--red-text)]"}`}>
                {final.delta >= 0 ? "+" : ""}{final.delta}
              </span>
              {final.promoted && <span className="a-badge a-badge-gold">Promoted to {arena.name}</span>}
              {final.demoted && <span className="a-badge">Dropped to {arena.name}</span>}
            </p>
          )}
          {!ranked && <p className="a-muted mt-1">{duel ? "Friendly duel" : "Practice bout"}: no trophies at stake.</p>}
        </div>

        <hr className="a-divider !my-5" />
        <div className="grid grid-cols-3 gap-y-5 gap-x-3">
          <Stat value={final.wpm} label="your wpm" />
          <Stat value={`${Math.round(final.accuracy)}%`} label="accuracy" />
          <Stat value={Math.round(final.damage)} label="damage dealt" />
          <Stat value={final.maxCombo} label="best run" />
          <Stat value={final.cleanWords} label="clean words" />
          <Stat value={final.oppWpm} label="their wpm" />
        </div>

        <hr className="a-divider !my-5" />
        <div className="flex items-baseline justify-between gap-3 mb-2 flex-wrap">
          <span className="a-display text-xl">{me.name}'s ranked career</span>
          <span className="a-muted text-base">practice: {career.practiceWins} of {career.practicePlayed} won</span>
        </div>
        <CareerGrid career={career} />
        <div className="mt-4"><ArenaProgress trophies={career.trophies} /></div>

        <div className="mt-6 flex flex-wrap gap-3 max-lg:sticky max-lg:bottom-0 max-lg:-mx-5 max-lg:px-5 max-lg:-mb-5 max-lg:py-3 max-lg:bg-[#0c0d10]">
          <button ref={primaryRef} type="button" className="a-btn a-btn-red" onClick={() => onExit("again")}>
            {duel ? "Rematch your friend" : ranked ? "Next opponent" : "Rematch"}
          </button>
          <button type="button" className="a-btn" onClick={() => onExit("lobby")}>Lobby</button>
          <button type="button" className="a-btn a-btn-ghost" onClick={() => onExit("home")}>Home</button>
        </div>
      </div>
    </div>
  );
}
