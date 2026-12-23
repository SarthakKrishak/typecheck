import { useEffect, useMemo, useRef, useState } from "react";
import { arenaFor, nextArena } from "../game/rules";
import { houseFighters, publicId, serverRecord, type LbPlayer } from "../net/leaderboard";
import { useBoard } from "../net/useBoard";
import { useArenaStore } from "../store/useArenaStore";
import { TrophyIcon } from "./ui";

const SHOW = 15;
/** CPU house fighters pad an arena's ladder until it has this many real players. */
const ENOUGH_PLAYERS = 10;

/** Live leaderboard: the player's current arena (it follows them as they climb), or everyone. */
export function Leaderboard() {
  const trophies = useArenaStore((s) => s.career.trophies);
  const career = useArenaStore((s) => s.career);
  const profile = useArenaStore((s) => s.profile);
  const arena = arenaFor(trophies);
  const next = nextArena(trophies);
  const [world, setWorld] = useState(false);
  const [pid, setPid] = useState("");
  const root = useRef<HTMLElement>(null);
  const { board, live, changed } = useBoard(world ? "all" : arena.id, root);
  const loading = !board;

  useEffect(() => { void publicId().then(setPid); }, []);

  const rows = useMemo(() => {
    const players = board?.players ?? [];
    // Your row as the server ranks it when it's on this board; otherwise your local career.
    const listed = pid ? players.find((p) => p.pid === pid) : undefined;
    const me: LbPlayer = listed
      ? { ...listed, name: profile.name.trim() || listed.name, color: profile.color, style: profile.style, you: true }
      : {
        pid: pid || "me", name: profile.name.trim() || "You", color: profile.color, style: profile.style,
        trophies, played: career.played, wins: career.wins, bestWpm: career.bestWpm, you: true,
      };
    const real = players.filter((p) => !pid || p.pid !== pid);
    const all = [...real];
    if (!world && players.length < ENOUGH_PLAYERS) all.push(...houseFighters(arena.id));
    // The world board only lists results the arena server has recorded.
    if (!world || listed) all.push(me);
    all.sort((a, b) => b.trophies - a.trophies || b.wins - a.wins || (a.you ? -1 : b.you ? 1 : 0));
    return all;
  }, [board, pid, profile, trophies, career, arena.id, world]);

  const myRank = rows.findIndex((r) => r.you) + 1;
  const top = rows.slice(0, SHOW);
  const meOutside = myRank > SHOW;
  // Only the top of a long board is loaded; below that the exact place isn't known.
  const beyond = !!board && board.total > board.players.length && myRank > board.players.length;

  return (
    <section ref={root} className="a-card p-5" aria-labelledby="lb-title">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 id="lb-title" className="a-display text-xl flex items-center gap-2">
            {world ? "World" : arena.name} leaderboard
            {live && <LiveBadge />}
          </h2>
          <p className="a-muted text-sm mt-1">
            {world ? "Every ranked fighter, in every arena. " : "Only fighters in your arena. "}
            {next ? <>Reach <b>{next.min} trophies</b> to move up to {next.name}.</> : "You're in the top arena."}
          </p>
        </div>
        <div className="text-right">
          <div className="a-display text-2xl leading-none">{!myRank ? "—" : beyond ? `${board.players.length}+` : `#${myRank}`}</div>
          <div className="a-muted text-sm">your rank</div>
        </div>
      </div>

      <div className="mt-3 flex gap-2" role="group" aria-label="Which leaderboard">
        {[false, true].map((w) => (
          <button key={String(w)} type="button" className={"a-chip"} aria-pressed={w === world} onClick={() => setWorld(w)}>
            {w ? "All arenas" : "My arena"}
          </button>
        ))}
      </div>

      <ol className="mt-3 list-none p-0 m-0" aria-busy={loading}>
        <li className="grid grid-cols-[2.2rem_1fr_3.2rem_3.2rem_3.6rem] gap-2 text-sm a-muted px-2 pb-1 border-b border-[var(--line-2)]">
          <span>#</span><span>fighter</span><span className="text-right">wins</span><span className="text-right">wpm</span><span className="flex justify-end"><TrophyIcon className="w-4 h-4" /><span className="sr-only">trophies</span></span>
        </li>
        {top.map((p, i) => <Row key={p.pid === changed ? `${p.pid}:${p.played}` : p.pid} p={p} rank={i + 1} flash={p.pid === changed} />)}
        {!loading && rows.length === 0 && <li className="text-center a-muted py-3">Nobody has fought a ranked bout yet. Be the first!</li>}
        {meOutside && (
          <>
            <li className="text-center a-muted leading-none py-1" aria-hidden>⋮</li>
            <Row p={rows[myRank - 1]!} rank={beyond ? undefined : myRank} />
          </>
        )}
      </ol>

      <p className="mt-2 text-sm a-muted">
        {loading ? "Loading rankings…" : board?.online
          ? `${board.total} real fighter${board.total === 1 ? "" : "s"} ${world ? "worldwide" : "in this arena"}.${!world && board.players.length < ENOUGH_PLAYERS ? " CPU house fighters fill the ladder." : ""}`
          : "Showing you and the CPU house fighters. Live rankings appear when the arena server is online."}
        {career.played === 0 && " Win a ranked bout to get on the board."}
      </p>
      {board?.online && (() => {
        const rec = serverRecord();
        return (
          <p className="mt-1 text-sm a-muted">
            Live rankings count ranked bouts refereed by the arena server
            {rec && rec.trophies !== trophies ? <> (yours: <b>{rec.trophies} trophies</b> from {rec.played} bouts; offline bouts only count on this device)</> : null}.
          </p>
        );
      })()}
    </section>
  );
}

/** Shown while changes are arriving as they happen. */
export function LiveBadge() {
  return <span className="a-badge"><span className="a-live-dot" aria-hidden />LIVE</span>;
}

function Row({ p, rank, flash }: { p: LbPlayer; rank?: number; flash?: boolean }) {
  return (
    <li
      className={`grid grid-cols-[2.2rem_1fr_3.2rem_3.2rem_3.6rem] gap-2 items-center px-2 py-1.5 border-b border-[var(--line)] ${p.you ? "a-you font-semibold" : ""} ${flash ? "a-row-flash" : ""}`}
      aria-current={p.you ? "true" : undefined}
    >
      <span className="a-display a-num a-muted">{rank ?? "…"}</span>
      <span className="flex items-center gap-2 min-w-0">
        <span className="w-1.5 h-5 shrink-0" style={{ background: p.color }} aria-hidden />
        <span className="truncate">{p.name}</span>
        {p.you && <span className="a-badge">You</span>}
        {p.cpu && <span className="a-badge">CPU</span>}
      </span>
      <span className="text-right a-num">{p.wins}</span>
      <span className="text-right a-num">{p.bestWpm || "—"}</span>
      <span className="text-right a-display a-num">{p.trophies}</span>
    </li>
  );
}
