import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArenaCanvas } from "../components/ArenaCanvas";
import { ArenaScene } from "../render/scene";
import { BotTypist, FightEngine } from "../game/fight";
import { arenaFor, MAX_HP, ROUND_SECONDS, type ArenaInfo, type FightStyle, type Side } from "../game/rules";
import type { MatchTicket } from "../net/matchmaking";
import { useArenaStore, type FighterProfile } from "../store/useArenaStore";
import { submitStats } from "../net/leaderboard";
import { ArenaProgress, CareerGrid, HpBar, SoundMixer, Stat } from "../components/ui";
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
  bench: { L: BenchInfo | null; R: BenchInfo | null };
  /** Team scoreboard above the HUD. */
  header: ReactNode;
  /** Bout intro / bout result card over the ring. */
  overlay: ReactNode;
  /** Replaces the typing strip while spectating. */
  watching: ReactNode;
  /** Concede this bout (the team match goes on). */
  onForfeit: () => void;
};

export function Fight({
  match, me, ranked, duel = false, venue, onExit, tag,
}: {
  match: MatchTicket; me: FighterProfile; ranked: boolean; duel?: boolean; venue: ArenaInfo; onExit: (to: ExitTo) => void;
  /** Tag-team bout (2v2). `me` is then the left-hand fighter: you, or your partner while spectating. */
  tag?: TagBout;
}) {
  const { opponent, words, startsAt, link, sport } = match;
  // Stable flags only: `tag` itself is a new object on every parent render.
  const spectator = !!tag?.spectator;
  const tagged = !!tag;
  const recordMatch = useArenaStore((s) => s.recordMatch);
  const career = useArenaStore((s) => s.career);

  const [scene] = useState(() => {
    const s = new ArenaScene({ leftColor: me.color, rightColor: opponent.color });
    s.venue = venue.name.toUpperCase();
    s.venueAccent = venue.accent;
    s.setStyles(me.style, opponent.style);
    s.setSport(sport);
    s.setNames(me.name, opponent.name);
    if (tag) { s.setBench("L", tag.bench.L); s.setBench("R", tag.bench.R); }
    return s;
  });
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
  const [now, setNow] = useState(() => performance.now());
  const [idx, setIdx] = useState(0);
  const [typed, setTyped] = useState("");
  const [results, setResults] = useState<Record<number, boolean>>({});
  const [focused, setFocused] = useState(true);
  const [final, setFinal] = useState<Final | null>(null);
  const [showCard, setShowCard] = useState(false);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);
  const koAtRef = useRef<number | null>(null);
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
    setFinal({
      winner, reason,
      wpm: e.wpm(), accuracy: e.accuracy(), damage: Math.min(MAX_HP, e.me.dealt), maxCombo: e.maxCombo, cleanWords: e.cleanWords,
      oppWpm: e.opp.wpm, oppDamage: Math.min(MAX_HP, e.opp.dealt),
      delta: rec.delta, promoted: rec.promoted, demoted: rec.demoted, trophiesAfter: rec.after,
    });
    // Only a forfeit of our own closes the link here (that IS the forfeit).
    // Any other ending leaves it open: the app shell closes it when we leave
    // the screen. Closing early would turn a bout the referee hasn't ruled on
    // yet (local KO / time-up fallback) into a forfeit loss.
    if (reason === "forfeit" && winner === "R") link?.close();
    // Tag team: the team screen shows its own bout card.
    if (!tagged) timers.current.push(window.setTimeout(() => setShowCard(true), reason === "ko" ? 2300 : 1600));
  }, [engine, scene, recordMatch, ranked, opponent, link, spectator, tagged]);

  /* ── Networking / CPU wiring ────────────────────────────── */
  useEffect(() => {
    if (link) {
      if (spectator) link.onLeft = (s) => engine.applySide("L", s);
      else engine.publish = (s) => link.send(s);
      link.onOpp = (s) => engine.applyOpp(s);
      link.onOver = (o) => finalize(o.winner === "you" ? "L" : o.winner === "opp" ? "R" : null, o.reason);
      link.onDrop = () => { if (!doneRef.current) finalize(null, "nocontest"); };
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
    let lastPaint = 0;
    crowdAmbience(true);
    const id = window.setInterval(() => {
      const n = performance.now();
      // Re-render the HUD at 4 Hz once fighting (every tick during the countdown).
      if (n < startsAt + 1000 || Math.floor(n / 250) !== Math.floor(lastPaint / 250)) { lastPaint = n; setNow(n); }
      // 3-2-1 drum hits, then the bell.
      const left = startsAt - n;
      const count = left > 2400 ? 3 : left > 1200 ? 2 : left > 0 ? 1 : 0;
      if (count && count !== lastCount && left < 3600) { lastCount = count; sfxDrum(count === 1); }
      if (!started && n >= startsAt) {
        started = true;
        engine.start(startsAt);
        botRef.current?.start(startsAt);
        setPhase((p) => (p === "countdown" ? "fight" : p));
        sfxBell(1);
        crowdAmbience(true);
        inputRef.current?.focus();
      }
      if (!started || doneRef.current) return;
      botRef.current?.tick(n);
      crowdLevel(scene.excitement);
      if (link && !spectator && n - lastBeat > 1500) { lastBeat = n; engine.pushMe(); }
      const elapsed = (n - startsAt) / 1000;
      if (engine.localKo) {
        koAtRef.current ??= n;
        // Local CPU bouts end here; refereed bouts wait for the server's
        // ruling, with a generous fallback in case it never arrives.
        const wait = link ? 8000 : 400;
        if (n - koAtRef.current > wait) finalize(engine.localKo === "L" ? "R" : "L", "ko");
      } else if (elapsed >= ROUND_SECONDS + (link ? 8 : 0)) {
        finalize(engine.leader(), "time");
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [startsAt, engine, scene, link, finalize, spectator]);

  /* ── Typing ─────────────────────────────────────────────── */
  const onInput = (val: string) => {
    if (phase !== "fight" || engine.over) { setTyped(""); return; }
    const word = words[idx % words.length]!;
    if (/\s/.test(val)) {
      const t = val.trim().split(/\s+/)[0] ?? "";
      if (!t) { setTyped(""); return; }
      // Mobile swipe / IME can deliver "word " in one event: count the
      // letters that never came through as single keystrokes.
      for (let i = typed.length; i < t.length; i++) {
        const okKey = t[i] === word[i];
        engine.key(okKey);
        if (!okKey) sfxKeyMiss();
      }
      const ok = t === word;
      engine.submit(word, t);
      // Archery has its own release sound (the bowstring), so skip the swish.
      if (ok && sport !== "archery") sfxWhoosh();
      setResults((r) => ({ ...r, [idx]: ok }));
      setIdx((i) => i + 1);
      setTyped("");
      return;
    }
    const v = val.slice(0, word.length + 8);
    if (v.length > typed.length) {
      for (let i = typed.length; i < v.length; i++) {
        const ok = v[i] === word[i];
        engine.key(ok);
        if (!ok) sfxKeyMiss();
      }
    }
    setTyped(v);
  };

  // Any printable key refocuses the typing box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (phase === "over") {
        if (showCard && e.key === "Enter" && (e.target as HTMLElement)?.tagName !== "BUTTON") { e.preventDefault(); onExit("again"); }
        return;
      }
      if (!spectator && document.activeElement !== inputRef.current && e.key.length === 1) inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, showCard, onExit, spectator]);

  const remaining = phase === "countdown" ? ROUND_SECONDS : Math.max(0, Math.ceil(ROUND_SECONDS - (now - startsAt) / 1000));
  const toStart = startsAt - now;
  const countLabel = toStart > 2400 ? "3" : toStart > 1200 ? "2" : toStart > 0 ? "1" : toStart > -900 ? "FIGHT!" : null;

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

  return (
    <div className="min-h-screen flex flex-col items-center px-3 md:px-6 py-3">
      <div className="w-full flex flex-col gap-3" style={{ maxWidth: `min(1120px, calc((100vh - ${tag ? 300 : 250}px) * 16 / 9))`, minWidth: "min(100%, 640px)" }}>
        {tag?.header}
        {/* HUD */}
        <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-3 md:gap-6">
          <div>
            <div className="flex items-baseline justify-between gap-2 mb-1">
              <span className="a-hud-name" style={{ color: me.color }}>{me.name}</span>
              {engine.me.combo >= 2 && <span key={engine.me.combo} className="a-combo text-lg" style={{ color: me.color }}>×{engine.me.combo} combo</span>}
            </div>
            <HpBar hp={engine.hpL} color={me.color} dir="ltr" />
          </div>
          <div className={`a-timer ${remaining <= 10 && phase === "fight" ? "urgent" : ""}`} aria-label={`${remaining} seconds left`}>{remaining}</div>
          <div>
            <div className="flex items-baseline justify-between gap-2 mb-1 flex-row-reverse">
              <span className="a-hud-name" style={{ color: opponent.color }}>
                {opponent.name}{opponent.isBot && <span className="a-badge ml-2 !text-[0.65rem] align-middle">CPU</span>}
              </span>
              {engine.opp.combo >= 2 && <span key={engine.opp.combo} className="a-combo text-lg" style={{ color: opponent.color }}>×{engine.opp.combo} combo</span>}
            </div>
            <HpBar hp={engine.hpR} color={opponent.color} dir="rtl" />
          </div>
        </div>

        {/* Ring */}
        <div className="relative a-card p-1.5 overflow-hidden">
          <div className="overflow-hidden" style={{ borderRadius: "8px 20px 8px 16px" }}>
            <ArenaCanvas scene={scene} maxDpr={1.5} label="The fight: your stickman versus your opponent in the ring" />
          </div>
          {phase !== "over" && countLabel && (
            <div className="a-countdown"><span key={countLabel}>{countLabel}</span></div>
          )}
          {tag?.overlay}
          {showCard && final && !tag && (
            <ResultCard final={final} ranked={ranked} duel={duel} me={me} opponent={opponent.name} career={career} onExit={onExit} />
          )}
        </div>

        {/* Typing strip (spectators watch instead) */}
        {spectator ? tag?.watching : <div
          className={`a-typebox ${!focused && phase === "fight" ? "unfocused" : ""}`}
          onMouseDown={(e) => { e.preventDefault(); inputRef.current?.focus(); }}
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
          <WordStrip words={words} idx={idx} typed={typed} results={results} waiting={phase === "countdown"} />
        </div>}

        <div className="flex items-center justify-between gap-3 flex-wrap">
          {spectator ? (
            <div className="flex gap-6 md:gap-8">
              <Stat value={engine.me.wpm} label={`${me.name}'s wpm`} accent="var(--red)" />
              <Stat value={`${Math.round(engine.me.acc)}%`} label="accuracy" />
              <Stat value={engine.maxCombo} label="best combo" />
              <Stat value={engine.opp.wpm} label={`${opponent.name}'s wpm`} accent="var(--blue)" />
            </div>
          ) : (
            <div className="flex gap-6 md:gap-8">
              <Stat value={phase === "fight" || phase === "over" ? engine.wpm(Math.max(now, startsAt + 1000)) : 0} label="your wpm" accent="var(--red)" />
              <Stat value={`${Math.round(engine.accuracy())}%`} label="accuracy" />
              <Stat value={engine.maxCombo} label="best combo" />
              <Stat value={engine.opp.wpm} label={`${opponent.isBot ? "cpu" : "their"} wpm`} accent="var(--blue)" />
            </div>
          )}
          <div className="flex gap-3 items-center">
            <SoundMixer up />
            {phase !== "over" && !spectator && (
              <button type="button" className={`a-btn a-btn-sm ${confirmQuit ? "a-btn-red" : "a-btn-ghost"}`} onClick={forfeit}>
                {confirmQuit ? (tag ? "Concede this bout?" : "Really forfeit?") : tag ? "🏳 Concede bout" : "🏳 Forfeit"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const WordStrip = memo(function WordStrip({ words, idx, typed, results, waiting }: {
  words: string[]; idx: number; typed: string; results: Record<number, boolean>; waiting: boolean;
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
      <div className="mt-1 text-base a-muted flex justify-between gap-3">
        <span>{waiting ? "Get ready: words appear here. Type them, hit space to strike." : "space = throw the punch · clean words build combos"}</span>
        <span className="hidden sm:inline">word {idx + 1}</span>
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
  const headline = final.reason === "nocontest" ? "NO CONTEST" : won ? "VICTORY!" : lost ? "DEFEAT" : "DRAW";
  const how =
    final.reason === "nocontest" ? "The connection dropped. This bout doesn't count."
      : final.reason === "ko" ? (won ? `You knocked out ${opponent}!` : `${opponent} knocked you out.`)
        : final.reason === "forfeit" ? (won ? `${opponent} fled the ring.` : "You threw in the towel.")
          : won ? "You won on points when the bell rang." : lost ? `${opponent} won on points.` : "Dead even on the scorecards.";
  const arena = arenaFor(final.trophiesAfter);
  const primaryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { primaryRef.current?.focus(); }, []);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-3 bg-[rgba(251,247,238,0.65)] backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-labelledby="result-title">
      <div className="a-card a-enter w-full max-w-2xl p-5 md:p-7 max-h-full overflow-y-auto">
        <div className="text-center">
          <h2 id="result-title" className="a-display text-5xl md:text-6xl" style={{ color: won ? "var(--green)" : lost ? "var(--red)" : "var(--ink)" }}>
            {headline}
          </h2>
          <p className="text-xl mt-1">{how}</p>
          {ranked && final.reason !== "nocontest" && (
            <p className="mt-2">
              <span className={`a-display text-3xl ${final.delta >= 0 ? "text-[var(--green)]" : "text-[var(--red)]"}`}>
                {final.delta >= 0 ? "+" : ""}{final.delta} 🏆
              </span>
              {final.promoted && <span className="a-badge ml-3 !bg-[var(--hl)]">⬆ Promoted to {arena.name}!</span>}
              {final.demoted && <span className="a-badge ml-3">⬇ Dropped to {arena.name}</span>}
            </p>
          )}
          {!ranked && <p className="a-muted mt-1">{duel ? "Friendly duel" : "Practice bout"}: no trophies at stake.</p>}
        </div>

        <hr className="a-divider my-5" />
        <div className="grid grid-cols-3 md:grid-cols-5 gap-3">
          <Stat value={final.wpm} label="wpm" accent="var(--red)" />
          <Stat value={`${Math.round(final.accuracy)}%`} label="accuracy" />
          <Stat value={Math.round(final.damage)} label="damage dealt" />
          <Stat value={final.maxCombo} label="best combo" />
          <Stat value={final.oppWpm} label={`${opponent}'s wpm`} accent="var(--blue)" />
        </div>

        <hr className="a-divider my-5" />
        <div className="flex items-baseline justify-between gap-3 mb-2 flex-wrap">
          <span className="a-display text-xl">{me.name}'s ranked career</span>
          <span className="a-muted text-base">practice: {career.practicePlayed} bouts · {career.practiceWins} wins</span>
        </div>
        <CareerGrid career={career} />
        <div className="mt-4"><ArenaProgress trophies={career.trophies} /></div>

        <div className="mt-6 flex flex-wrap gap-3 justify-center">
          <button ref={primaryRef} type="button" className="a-btn a-btn-red" onClick={() => onExit("again")}>
            {duel ? "↻ Rematch your friend" : ranked ? "⚔ Next opponent" : "↻ Rematch"}
          </button>
          <button type="button" className="a-btn" onClick={() => onExit("lobby")}>Lobby</button>
          <button type="button" className="a-btn a-btn-ghost" onClick={() => onExit("home")}>Home</button>
        </div>
      </div>
    </div>
  );
}
