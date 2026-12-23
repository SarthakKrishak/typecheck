import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Fight, type BenchInfo, type TagBout } from "./Fight";
import { RingWalk, type Card } from "../components/RingWalk";
import { boutScene, type ArenaScene } from "../render/scene";
import { lite } from "../lib/color";
import { arenaFor, BOT_TIERS, SPORTS, STYLES } from "../game/rules";
import { COUNTDOWN_MS, fightWords, type MatchTicket, type Opponent } from "../net/matchmaking";
import {
  BOUTS, findMember, score, TEAM_COLORS, TEAM_NAMES, TeamLink, teamOf,
  type BoutResult, type BoutStart, type MatchResult, type TeamIdx, type TeamMember, type TeamRoom,
} from "../net/teamRoom";
import { useArenaStore, type FighterProfile } from "../store/useArenaStore";
import { Logo, SoundMixer, SportIcon, TrophyIcon } from "../components/ui";

/* ═══════════════════════════════════════════════════════════════════
   Tag team (2v2).
   Team room: invite link, two corners with an ordered pair each (the
   top fighter boxes first), switch corners, swap the order, fill empty
   slots with CPUs. The match: bout 1 = both teams' first fighters,
   bout 2 = the second pair, partners waiting at ringside. Each bout is
   the normal Fight screen; whoever isn't fighting watches it live.
   ═══════════════════════════════════════════════════════════════════ */

type Active = {
  key: number;
  bout: number;
  mySide: TeamIdx;
  spectator: boolean;
  left: FighterProfile;
  ticket: MatchTicket;
  scene: ArenaScene;
  bench: { L: BenchInfo | null; R: BenchInfo | null };
  /** Who fought each bout of this match so far (for the final card). */
  names: BoutNames[];
};

/** Who fought a bout, for the final card. */
type BoutNames = { l: string; r: string; lc: string; rc: string };

const other = (t: TeamIdx): TeamIdx => (t === 0 ? 1 : 0);
const styleLabel = (s: string) => STYLES.find((x) => x.id === s)?.label ?? s;
const tierOf = (id: string | null) => BOT_TIERS.find((t) => t.id === id);
const bench = (m: TeamMember | null | undefined): BenchInfo | null => (m ? { name: m.name, color: m.color, style: m.style } : null);
const howWon = (r: BoutResult["reason"]) => (r === "ko" ? "by K.O." : r === "forfeit" ? "by forfeit" : "on points");

/** Build one bout as seen from my corner (my team is always on the left). */
function buildBout(link: TeamLink, room: TeamRoom, start: BoutStart, mine: FighterProfile, earlier: BoutNames[]): Active | null {
  const mySide = teamOf(room, room.you) ?? 0;
  const lId = start.fighters[mySide], rId = start.fighters[other(mySide)];
  const L = findMember(room, lId), R = findMember(room, rId);
  if (!L || !R) return null;
  const spectator = lId !== room.you;
  const left: FighterProfile = spectator
    ? { name: L.name, color: L.color, style: L.style, catchphrase: L.catchphrase, sport: room.sport }
    : mine;
  // Two fighters in the same colour would be impossible to tell apart.
  const rColor = R.color !== left.color ? R.color : left.color === "#1d4ed8" ? "#e63946" : "#1d4ed8";
  const opponent: Opponent = {
    name: R.name, color: rColor, style: R.style, catchphrase: R.catchphrase,
    stats: R.stats, isBot: !!R.cpu, tier: tierOf(R.cpu),
  };
  const partner = (t: TeamIdx, id: string) => room.teams[t].find((m) => m && m.id !== id) ?? null;
  const top = Math.max(0, ...room.teams.flat().map((m) => m?.stats.trophies ?? 0));
  const corners = { L: bench(partner(mySide, lId)), R: bench(partner(other(mySide), rId)) };
  return {
    key: start.seq,
    bout: start.bout,
    mySide,
    spectator,
    left,
    ticket: { opponent, sport: room.sport, words: start.words, startsAt: start.startsAt, link: link.boutLink(start.bout, mySide, !spectator) },
    scene: boutScene({ left, right: opponent, sport: room.sport, venue: arenaFor(top), bench: corners, introUntil: start.startsAt - COUNTDOWN_MS }),
    bench: corners,
    names: [...earlier.slice(0, start.bout), { l: left.name, r: R.name, lc: left.color, rc: rColor }],
  };
}

export function TagTeam({ code, create, onExit }: { code: string; create: boolean; onExit: (notice?: string) => void }) {
  const [link, setLink] = useState<TeamLink | null>(null);
  const [room, setRoom] = useState<TeamRoom | null>(null);
  const [active, setActive] = useState<Active | null>(null);
  /** The finished bout's card (plus the match result after the last bout). */
  const [over, setOver] = useState<{ res: BoutResult; match: MatchResult | null } | null>(null);
  const [waking, setWaking] = useState(false);
  const activeRef = useRef<Active | null>(null);
  const resTimer = useRef(0);
  const onExitRef = useRef(onExit);
  useEffect(() => { onExitRef.current = onExit; }, [onExit]);

  const show = useCallback((a: Active | null) => {
    activeRef.current?.ticket.link?.close();
    activeRef.current = a;
    window.clearTimeout(resTimer.current);
    setActive(a);
    setOver(null);
  }, []);

  // Connect. Deferred one tick so React StrictMode's mount→unmount→mount
  // doesn't open (and instantly drop) a room.
  useEffect(() => {
    const ac = new AbortController();
    let l: TeamLink | null = null;
    const listen = (x: TeamLink) => x.subscribe((e) => {
      if (e.t === "room") setRoom(e.room);
      else if (e.t === "bout") {
        const a = x.room && buildBout(x, x.room, e.start, useArenaStore.getState().profile, activeRef.current?.names ?? []);
        if (a) show(a);
      } else if (e.t === "boutOver") {
        if (activeRef.current?.bout !== e.result.bout) return;
        // Let the K.O. / decision play out before the card slides in.
        window.clearTimeout(resTimer.current);
        resTimer.current = window.setTimeout(() => setOver({ res: e.result, match: e.match }), e.result.reason === "ko" ? 1900 : 1300);
      } else if (e.t === "closed") {
        onExitRef.current("Lost the connection to the team room.");
      }
    });
    const t = window.setTimeout(() => {
      const st = useArenaStore.getState();
      TeamLink.open({
        create, code, me: st.profile, stats: st.publicStats(), clientId: st.clientId,
        signal: ac.signal, onRetry: () => { if (!ac.signal.aborted) setWaking(true); },
      }).then(
        (x) => {
          if (ac.signal.aborted) { x.close(); return; }
          l = x;
          listen(x);
          setLink(x);
          setRoom(x.room);
        },
        (e: unknown) => { if (!ac.signal.aborted) onExitRef.current((e as Error)?.message || "Couldn't open the team room."); },
      );
    }, 0);
    const bye = () => l?.close();
    window.addEventListener("pagehide", bye);
    return () => {
      ac.abort();
      window.clearTimeout(t);
      window.clearTimeout(resTimer.current);
      window.removeEventListener("pagehide", bye);
      activeRef.current?.ticket.link?.close();
      l?.close();
    };
  }, [code, create, show]);

  // A new bout (or going back to the room) starts at the top of the page.
  const view = active?.key ?? 0;
  useEffect(() => { window.scrollTo({ top: 0 }); }, [view]);

  const leave = useCallback(() => { link?.close(); onExitRef.current(); }, [link]);

  if (!link || !room) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center px-5 text-center a-enter">
        <h1 className="a-title text-4xl md:text-5xl"><span className="a-dots">{create ? "Opening the tag team room" : "Joining the tag team"}</span></h1>
        {waking && <p className="text-xl a-muted mt-3" role="status">Waking up the arena server…</p>}
        <button type="button" className="a-btn a-btn-sm mt-10" onClick={() => onExitRef.current()}>Cancel</button>
      </div>
    );
  }

  if (!active) return <TeamLobby room={room} link={link} onLeave={leave} />;

  const s = score(room.results);
  const me = active.mySide, them = other(me);
  const winnerName = (r: BoutResult) => (r.winner == null ? null : r.winner === me ? active.left.name : active.ticket.opponent.name);
  const next = active.bout + 1 < BOUTS
    ? { l: findMember(room, room.teams[me][active.bout + 1]?.id ?? "")?.name, r: findMember(room, room.teams[them][active.bout + 1]?.id ?? "")?.name }
    : null;

  let overlay: ReactNode = null;
  if (over) {
    const { res: boutRes, match } = over;
    overlay = match
      ? <MatchCard room={room} mySide={me} match={match} bouts={active.names} results={room.results} link={link} onBack={() => show(null)} onLeave={leave} />
      : (
        <div className="absolute inset-0 z-20 grid place-items-center p-3 bg-black/55">
          <div className="a-card a-enter p-5 md:p-6 text-center max-w-md" role="status">
            <div className="a-muted">Bout {boutRes.bout + 1} result</div>
            <h2 className="a-title text-5xl mt-1" style={{ color: boutRes.winner == null ? "var(--text)" : boutRes.winner === me ? "var(--green)" : "var(--red-text)" }}>
              {winnerName(boutRes) ? `${winnerName(boutRes)} wins` : "Draw"}
            </h2>
            {boutRes.winner != null && <p className="text-xl">{howWon(boutRes.reason)}</p>}
            <p className="a-display text-2xl mt-3">
              <span style={{ color: lite(TEAM_COLORS[me]) }}>{s[me]}</span> – <span style={{ color: lite(TEAM_COLORS[them]) }}>{s[them]}</span>
            </p>
            {next && <p className="a-muted text-lg mt-2">Next up: <b>{next.l ?? "?"}</b> vs <b>{next.r ?? "?"}</b></p>}
          </div>
        </div>
      );
  }

  const tag: TagBout = {
    spectator: active.spectator,
    header: <TeamBar room={room} mySide={me} bout={active.bout} onLeave={leave} />,
    intro: <BoutIntro active={active} />,
    overlay,
    watching: (
      <div className="a-typebox !cursor-default text-center" role="status">
        <div className="a-display text-2xl">You're ringside for <span style={{ color: lite(active.left.color) }}>{active.left.name}</span></div>
        <div className="a-muted mt-1">
          {active.bout === 0 ? "You're up next: your bout starts as soon as this one ends." : "Your bout is done. Your partner decides the match now."}
        </div>
      </div>
    ),
    onForfeit: () => link.forfeit(),
  };

  return (
    <Fight
      key={active.key}
      scene={active.scene}
      match={active.ticket}
      me={active.left}
      ranked={false}
      onExit={leave}
      tag={tag}
    />
  );
}

/* ── During the match ─────────────────────────────────────────── */

function TeamBar({ room, mySide, bout, onLeave }: { room: TeamRoom; mySide: TeamIdx; bout: number; onLeave: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const s = score(room.results);
  const them = other(mySide);
  const names = (t: TeamIdx) => room.teams[t].map((m) => m?.name ?? "?").join(" & ");
  const quit = () => {
    if (!confirm) { setConfirm(true); window.setTimeout(() => setConfirm(false), 3000); return; }
    onLeave();
  };
  return (
    <div className="mx-auto max-w-[1280px] mb-2 pb-2 border-b border-[var(--line)] grid grid-cols-[1fr_auto_1fr_auto] items-center gap-3">
      <div className="min-w-0">
        <div className="a-display text-sm" style={{ color: lite(TEAM_COLORS[mySide]) }}>{TEAM_NAMES[mySide]}, your team</div>
        <div className="truncate text-lg leading-tight">{names(mySide)}</div>
      </div>
      <div className="text-center">
        <div className="a-display text-3xl leading-none">
          <span style={{ color: lite(TEAM_COLORS[mySide]) }}>{s[mySide]}</span> – <span style={{ color: lite(TEAM_COLORS[them]) }}>{s[them]}</span>
        </div>
        <div className="a-muted text-sm">Bout {Math.min(bout + 1, BOUTS)} of {BOUTS}</div>
      </div>
      <div className="min-w-0 text-right">
        <div className="a-display text-sm" style={{ color: lite(TEAM_COLORS[them]) }}>{TEAM_NAMES[them]}</div>
        <div className="truncate text-lg leading-tight">{names(them)}</div>
      </div>
      <button type="button" className={`a-btn a-btn-sm ${confirm ? "a-btn-red" : "a-btn-ghost"}`} onClick={quit} title="Leave the tag team match">
        {confirm ? "Really leave?" : "Leave"}
      </button>
    </div>
  );
}

/** Both fighters' entrances, until the 3-2-1 takes over. */
function BoutIntro({ active }: { active: Active }) {
  const { left, ticket: { opponent, sport }, bench: b, names } = active;
  const card = (c: { name: string; color: string; style: string; catchphrase: string }, t: TeamIdx, partner: BenchInfo | null): Card => ({
    name: c.name, color: c.color, corner: TEAM_NAMES[t], quote: c.catchphrase.trim(),
    facts: [styleLabel(c.style), ...(partner ? [`partner: ${partner.name}`] : [])],
  });
  return (
    <RingWalk
      scene={active.scene}
      event={<>Tag team, bout {active.bout + 1} of {BOUTS}<span className="block text-base font-normal text-[#c9cbd1]">{SPORTS.find((x) => x.id === sport)?.label}{active.spectator ? ", you're watching this one from ringside" : ""}</span></>}
      left={card(left, active.mySide, b.L)}
      right={card(opponent, other(active.mySide), b.R)}
      tape={[
        { label: "style", left: styleLabel(left.style), right: styleLabel(opponent.style) },
        { label: "at ringside", left: b.L?.name ?? "—", right: b.R?.name ?? "—" },
        ...(names.length > 1 ? [{ label: "bout 1", left: names[0]!.l, right: names[0]!.r }] : []),
      ]}
    />
  );
}

function MatchCard({ room, mySide, match, bouts, results, link, onBack, onLeave }: {
  room: TeamRoom; mySide: TeamIdx; match: MatchResult; bouts: BoutNames[];
  results: BoutResult[]; link: TeamLink; onBack: () => void; onLeave: () => void;
}) {
  const won = match.winner === mySide;
  const lost = match.winner != null && !won;
  const them = other(mySide);
  const isHost = room.host === room.you;
  const tie = match.wins[0] === match.wins[1];
  const primary = useRef<HTMLButtonElement>(null);
  useEffect(() => { primary.current?.focus({ preventScroll: true }); }, []);
  const full = room.teams.every((t) => t.every(Boolean));
  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-3 bg-black/70" role="dialog" aria-modal="true" aria-labelledby="team-result">
      <div className="a-card a-enter w-full max-w-xl p-5 md:p-7 max-h-full overflow-y-auto text-center">
        <h2 id="team-result" className="a-title text-5xl md:text-6xl" style={{ color: won ? "var(--green)" : lost ? "var(--red-text)" : "var(--text)" }}>
          {won ? "Your team wins" : lost ? "Your team loses" : "Team draw"}
        </h2>
        <p className="a-display text-3xl mt-2">
          <span style={{ color: lite(TEAM_COLORS[mySide]) }}>{match.wins[mySide]}</span> – <span style={{ color: lite(TEAM_COLORS[them]) }}>{match.wins[them]}</span>
        </p>
        {tie && (
          <p className="a-muted text-lg">
            Level on bouts, so total damage decides: {Math.round(match.dmg[mySide])} vs {Math.round(match.dmg[them])}.
          </p>
        )}
        <hr className="a-divider !my-4" />
        <ol className="text-left flex flex-col gap-2">
          {results.map((r) => {
            const n = bouts[r.bout];
            const winner = r.winner == null ? null : r.winner === mySide ? n?.l : n?.r;
            return (
              <li key={r.bout} className="flex items-baseline justify-between gap-3 flex-wrap">
                <span className="text-lg">
                  <b>Bout {r.bout + 1}:</b> <span style={{ color: lite(n?.lc ?? "#fff") }}>{n?.l ?? "?"}</span> vs <span style={{ color: lite(n?.rc ?? "#fff") }}>{n?.r ?? "?"}</span>
                </span>
                <span className="a-muted">{winner ? `${winner} ${howWon(r.reason)}` : "draw"}</span>
              </li>
            );
          })}
        </ol>
        <p className="a-muted mt-4">Tag team bouts are friendly: no trophies at stake.</p>
        <div className="mt-5 flex flex-wrap gap-3 justify-center">
          {isHost ? (
            <button ref={primary} type="button" className="a-btn a-btn-red" disabled={!full} onClick={() => link.start(fightWords())}>
              Rematch, same teams
            </button>
          ) : null}
          <button ref={isHost ? undefined : primary} type="button" className="a-btn" onClick={onBack}>Back to team room</button>
          <button type="button" className="a-btn a-btn-ghost" onClick={onLeave}>Leave</button>
        </div>
        {!isHost && <p className="a-muted mt-3">The host can start a rematch any time.</p>}
      </div>
    </div>
  );
}

/* ── Team room (before the match) ─────────────────────────────── */

function InviteLink({ code }: { code: string }) {
  const url = `${location.origin}/?team=${code}`;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); window.setTimeout(() => setCopied(false), 2000); }
    catch { (document.getElementById("team-link") as HTMLInputElement | null)?.select(); }
  };
  const canShare = typeof navigator.share === "function";
  return (
    <div className="a-card mt-6 w-full max-w-2xl p-4 md:p-5">
      <div className="a-display text-xl">Send this link to your teammates and rivals</div>
      <p className="a-muted">Anyone with it joins the room (up to 4 fighters). Code <b className="a-mono">{code}</b></p>
      <div className="mt-3 flex gap-2 flex-wrap">
        <input id="team-link" className="a-input !text-base !w-auto flex-1 min-w-0" readOnly value={url} onFocus={(e) => e.currentTarget.select()} aria-label="Team invite link" />
        <button type="button" className="a-btn a-btn-sm" onClick={copy}>{copied ? "Copied" : "Copy link"}</button>
        {canShare && (
          <button type="button" className="a-btn a-btn-sm" onClick={() => navigator.share({ title: "KeyKO tag team", text: "Join my 2v2 tag team typing fight!", url }).catch(() => {})}>
            Share
          </button>
        )}
      </div>
    </div>
  );
}

function TeamLobby({ room, link, onLeave }: { room: TeamRoom; link: TeamLink; onLeave: () => void }) {
  const [tier, setTier] = useState("brawler");
  const isHost = room.host === room.you;
  const myTeam = teamOf(room, room.you);
  const filled = room.teams.flat().filter(Boolean).length;
  const host = findMember(room, room.host);
  const sport = SPORTS.find((x) => x.id === room.sport) ?? SPORTS[0]!;

  return (
    <div className="min-h-screen px-4 md:px-8 py-6 flex flex-col items-center a-enter">
      <div className="w-full max-w-5xl flex items-center justify-between gap-3">
        <Logo />
        <SoundMixer />
      </div>

      <div className="text-center mt-6">
        <h1 className="a-title text-5xl md:text-6xl">Pick your tag partner</h1>
        <p className="a-muted text-lg mt-2 max-w-2xl">
          Two v two at {sport.label.toLowerCase()}. Each corner sends its <b>top</b> fighter in first. When that bout ends, the second pair tags in.
          Whoever isn't fighting waits at ringside and watches live.
        </p>
      </div>

      <InviteLink code={room.code} />

      <div className="mt-7 w-full max-w-5xl grid md:grid-cols-[1fr_auto_1fr] gap-5 md:gap-6 items-start">
        {([0, 1] as const).map((t) => (
          <TeamPanel key={t} room={room} t={t} link={link} tier={tier} myTeam={myTeam} isHost={isHost} after={t === 0 ? <div className="a-title text-4xl a-muted select-none self-center hidden md:block" aria-hidden>vs</div> : null} />
        ))}
      </div>

      {isHost && (
        <div className="mt-6 w-full max-w-5xl grid md:grid-cols-2 gap-4">
          <div className="a-card p-4">
            <span className="a-label" id="tt-sport">Sport (host picks)</span>
            <div role="radiogroup" aria-labelledby="tt-sport" className="flex flex-wrap gap-2">
              {SPORTS.map((sp) => (
                <button key={sp.id} type="button" role="radio" aria-checked={room.sport === sp.id} className="a-chip inline-flex items-center gap-2" onClick={() => link.setSport(sp.id)}>
                  <SportIcon sport={sp.id} className="w-5 h-5" /> {sp.label}
                </button>
              ))}
            </div>
          </div>
          <div className="a-card p-4">
            <span className="a-label" id="tt-tier">CPU strength (for “Add CPU”)</span>
            <div role="radiogroup" aria-labelledby="tt-tier" className="flex flex-wrap gap-2">
              {BOT_TIERS.map((t) => (
                <button key={t.id} type="button" role="radio" aria-checked={tier === t.id} className="a-chip" onClick={() => setTier(t.id)}>
                  {t.label} <span className="a-muted text-sm">{t.wpm} wpm</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="mt-8 flex flex-col items-center gap-2 text-center">
        {isHost ? (
          <>
            <button type="button" className="a-btn a-btn-red a-btn-lg" disabled={filled < 4} onClick={() => link.start(fightWords())}>
              Start the match
            </button>
            <p className="a-muted text-lg" aria-live="polite">
              {filled < 4
                ? `${4 - filled} empty ${4 - filled === 1 ? "slot" : "slots"}: send the link, or fill ${4 - filled === 1 ? "it" : "them"} with a CPU.`
                : "Everyone's in."}
            </p>
          </>
        ) : (
          <p className="a-display text-2xl" aria-live="polite"><span className="a-dots">Waiting for {host?.name ?? "the host"} to ring the bell</span></p>
        )}
        <p className="a-muted max-w-xl">
          Most bouts won takes the match. At one win each, the team that dealt more total damage wins. Friendly: no trophies at stake.
        </p>
        <button type="button" className="a-btn a-btn-sm a-btn-ghost mt-4" onClick={onLeave}>Leave the team room</button>
      </div>
    </div>
  );
}

function TeamPanel({ room, t, link, tier, myTeam, isHost, after }: {
  room: TeamRoom; t: TeamIdx; link: TeamLink; tier: string; myTeam: TeamIdx | null; isHost: boolean; after: ReactNode;
}) {
  const team = room.teams[t];
  const mine = myTeam === t;
  const hasRoom = team.some((m) => !m || !!m.cpu);
  return (
    <>
      <section className={`a-card overflow-hidden w-full`} aria-label={TEAM_NAMES[t]}>
        <header className="flex items-center justify-between gap-2 px-4 py-2 " style={{ background: TEAM_COLORS[t] }}>
          <span className="a-display text-white text-xl">{TEAM_NAMES[t]}</span>
          {mine && <span className="a-badge !bg-black/40">Your team</span>}
        </header>
        <ol className="p-3 flex flex-col gap-2">
          {team.map((m, slot) => (
            <Slot key={slot} m={m} slot={slot} t={t} room={room} link={link} tier={tier} isHost={isHost} />
          ))}
        </ol>
        <div className="px-3 pb-3 flex gap-2 flex-wrap">
          {(mine || isHost) && (
            <button type="button" className="a-btn a-btn-sm" onClick={() => link.swap(t)} title="Swap who fights first">
              Swap order
            </button>
          )}
          {!mine && myTeam != null && (
            <button type="button" className="a-btn a-btn-sm" disabled={!hasRoom} onClick={() => link.switchTeam()}>
              {hasRoom ? `Join ${TEAM_NAMES[t]}` : "Team full"}
            </button>
          )}
        </div>
      </section>
      {after}
    </>
  );
}

function Slot({ m, slot, t, room, link, tier, isHost }: {
  m: TeamMember | null; slot: number; t: TeamIdx; room: TeamRoom; link: TeamLink; tier: string; isHost: boolean;
}) {
  const you = !!m && m.id === room.you;
  const cpuTier = m ? tierOf(m.cpu) : undefined;
  return (
    <li className={`px-3 py-2 flex items-center gap-3 min-h-[4rem] rounded-[3px] ${you ? "a-you" : "bg-[var(--panel-2)]"}`}>
      <span className="a-display text-lg w-10 shrink-0 text-center leading-none">
        {slot === 0 ? "1st" : "2nd"}
        <span className="block a-muted text-xs font-normal">bout {slot + 1}</span>
      </span>
      {m ? (
        <>
          <span className="w-1.5 h-9 shrink-0" style={{ background: m.color }} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="a-display text-xl truncate block leading-tight" style={{ color: lite(m.color) }}>{m.name}</span>
            <span className="a-muted text-sm">
              {cpuTier ? <>CPU, {cpuTier.label}, {cpuTier.wpm} wpm</> : <>{styleLabel(m.style)}, <TrophyIcon className="w-3.5 h-3.5 inline -mt-0.5" /> {m.stats.trophies}</>}
            </span>
          </span>
          {you && <span className="a-badge">You</span>}
          {m.id === room.host && <span className="a-badge a-badge-gold">Host</span>}
          {m.cpu && isHost && (
            <button type="button" className="a-chip !min-h-0 !py-1 !text-sm" onClick={() => link.kick(m.id)} aria-label={`Remove ${m.name}`}>Remove</button>
          )}
        </>
      ) : (
        <>
          <span className="a-muted flex-1">Waiting for a friend…</span>
          {isHost && (
            <button type="button" className="a-btn a-btn-sm" onClick={() => link.addCpu(t, tier)}>Add CPU</button>
          )}
        </>
      )}
    </li>
  );
}
