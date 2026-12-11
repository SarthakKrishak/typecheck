import { useEffect, useMemo, useState } from "react";
import { arenaFor, nextArena } from "../game/rules";
import { cachedBoard, fetchBoard, houseFighters, publicId, serverRecord, type Board, type LbPlayer } from "../net/leaderboard";
import { useArenaStore } from "../store/useArenaStore";
import { TrophyIcon } from "./ui";

const SHOW = 15;

/** Leaderboard for the player's CURRENT arena only; switches as they climb. */
export function Leaderboard() {
  const trophies = useArenaStore((s) => s.career.trophies);
  const career = useArenaStore((s) => s.career);
  const profile = useArenaStore((s) => s.profile);
  const arena = arenaFor(trophies);
  const next = nextArena(trophies);
  const [board, setBoard] = useState<Board | null>(() => cachedBoard(arena.id));
  const [pid, setPid] = useState("");
  const [loading, setLoading] = useState(!board);

  useEffect(() => { void publicId().then(setPid); }, []);

  useEffect(() => {
    const ac = new AbortController();
    setBoard(cachedBoard(arena.id));
    setLoading(!cachedBoard(arena.id));
    fetchBoard(arena.id, ac.signal).then(
      (b) => { setBoard(b); setLoading(false); },
      () => { /* aborted */ },
    );
    return () => ac.abort();
  }, [arena.id]);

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
    const all = [...real, ...houseFighters(arena.id), me];
    all.sort((a, b) => b.trophies - a.trophies || b.wins - a.wins || (a.you ? -1 : b.you ? 1 : 0));
    return all;
  }, [board, pid, profile, trophies, career, arena.id]);

  const myRank = rows.findIndex((r) => r.you) + 1;
  const top = rows.slice(0, SHOW);
  const meOutside = myRank > SHOW;

  return (
    <section className="a-card a-card-flat p-5" aria-labelledby="lb-title">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 id="lb-title" className="a-display text-xl flex items-center gap-2">
            <TrophyIcon className="w-6 h-6" /> {arena.name} leaderboard
          </h2>
          <p className="a-muted text-base leading-tight">
            Only fighters in your arena.{" "}
            {next ? <>Reach <b>{next.min} 🏆</b> to move up to {next.name}.</> : "You're in the top arena."}
          </p>
        </div>
        <div className="text-right">
          <div className="a-display text-2xl leading-none">#{myRank}</div>
          <div className="a-muted text-sm">your rank</div>
        </div>
      </div>

      <ol className="mt-3 list-none p-0 m-0" aria-busy={loading}>
        <li className="grid grid-cols-[2.2rem_1fr_3.2rem_3.2rem_3.6rem] gap-2 text-sm a-muted px-2 pb-1 border-b-2 border-dashed border-[rgba(27,27,31,0.25)]">
          <span>#</span><span>fighter</span><span className="text-right">wins</span><span className="text-right">wpm</span><span className="text-right">🏆</span>
        </li>
        {top.map((p, i) => <Row key={p.pid} p={p} rank={i + 1} />)}
        {meOutside && (
          <>
            <li className="text-center a-muted leading-none py-1" aria-hidden>⋮</li>
            <Row p={rows[myRank - 1]!} rank={myRank} />
          </>
        )}
      </ol>

      <p className="mt-2 text-sm a-muted">
        {loading ? "Loading rankings…" : board?.live
          ? `${board.total} real fighter${board.total === 1 ? "" : "s"} in this arena · CPU house fighters fill the ladder.`
          : "Showing you and the CPU house fighters. Live rankings appear when the arena server is online."}
        {career.played === 0 && " Win a ranked bout to get on the board."}
      </p>
      {board?.live && (() => {
        const rec = serverRecord();
        return (
          <p className="mt-1 text-sm a-muted">
            Live rankings count ranked bouts refereed by the arena server
            {rec && rec.trophies !== trophies ? <> (yours: <b>{rec.trophies} 🏆</b> from {rec.played} bouts; offline bouts only count on this device)</> : null}.
          </p>
        );
      })()}
    </section>
  );
}

function Row({ p, rank }: { p: LbPlayer; rank: number }) {
  const medal = rank === 1 ? "🥇" : rank === 2 ? "🥈" : rank === 3 ? "🥉" : null;
  return (
    <li
      className={`grid grid-cols-[2.2rem_1fr_3.2rem_3.2rem_3.6rem] gap-2 items-center px-2 py-1 text-[1.02rem] ${p.you ? "bg-[rgba(255,228,92,0.65)] rounded-[6px_14px_6px_12px] font-bold" : ""}`}
      aria-current={p.you ? "true" : undefined}
    >
      <span className="a-display">{medal ?? rank}</span>
      <span className="flex items-center gap-2 min-w-0">
        <span className="w-3 h-3 rounded-full border-2 border-[var(--ink)] shrink-0" style={{ background: p.color }} aria-hidden />
        <span className="truncate">{p.name}</span>
        {p.you && <span className="a-badge !text-[0.6rem] !py-0">YOU</span>}
        {p.cpu && <span className="a-badge !text-[0.6rem] !py-0" style={{ background: "#e0e7ff" }}>CPU</span>}
      </span>
      <span className="text-right a-mono text-sm">{p.wins}</span>
      <span className="text-right a-mono text-sm">{p.bestWpm || "—"}</span>
      <span className="text-right a-display">{p.trophies}</span>
    </li>
  );
}
