import { useCallback, useEffect, useRef, useState } from "react";
import "./arena.css";
import { Home } from "./screens/Home";
import { Lobby } from "./screens/Lobby";
import { Searching } from "./screens/Searching";
import { Versus } from "./screens/Versus";
import { Fight, type ExitTo } from "./screens/Fight";
import { practiceTicket, searchMatch, type MatchTicket } from "./net/matchmaking";
import { arenaFor, type ArenaInfo, type BotTier } from "./game/rules";
import { useArenaStore } from "./store/useArenaStore";

/* ═══════════════════════════════════════════════════════════════════
   Typecheck Arena — screen flow:
   home → lobby → searching (swords) → versus → fight (+ result card)
   ═══════════════════════════════════════════════════════════════════ */

type Bout = { ticket: MatchTicket; ranked: boolean; venue: ArenaInfo; tier?: BotTier };
type Screen =
  | { id: "home" }
  | { id: "lobby" }
  | { id: "search"; ranked: boolean; tier?: BotTier }
  | { id: "versus"; bout: Bout }
  | { id: "fight"; bout: Bout; key: number };

export default function ArenaApp() {
  const [screen, setScreen] = useState<Screen>(() => ({ id: location.hash === "#lobby" ? "lobby" : "home" }));
  const [status, setStatus] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const skipRef = useRef<AbortController | null>(null);
  const [cpuAt, setCpuAt] = useState<number | null>(null);
  const fightKey = useRef(0);

  useEffect(() => {
    document.documentElement.dataset.app = "arena";
    const prevTitle = document.title;
    document.title = "Typecheck Arena: type to fight";
    return () => { delete document.documentElement.dataset.app; document.title = prevTitle; };
  }, []);

  useEffect(() => { window.scrollTo({ top: 0 }); }, [screen.id]);

  // The shell owns an online bout's network link: leaving versus/fight by
  // any route (lobby, home, Back button, next search) closes it, which the
  // referee treats as a forfeit if the bout was still running.
  const linkRef = useRef<MatchTicket["link"]>(null);
  useEffect(() => {
    const current = screen.id === "versus" || screen.id === "fight" ? screen.bout.ticket.link : null;
    if (linkRef.current && linkRef.current !== current) linkRef.current.close();
    linkRef.current = current;
  }, [screen]);
  useEffect(() => {
    const bye = () => linkRef.current?.close();
    window.addEventListener("pagehide", bye);
    return () => window.removeEventListener("pagehide", bye);
  }, []);

  // Keep the browser Back button useful between home and lobby.
  useEffect(() => {
    const want = screen.id === "home" ? "" : "#lobby";
    if (location.hash !== want && (screen.id === "home" || screen.id === "lobby")) {
      history.pushState(null, "", want || location.pathname);
    }
  }, [screen.id]);
  useEffect(() => {
    const onPop = () => {
      abortRef.current?.abort();
      setScreen({ id: location.hash === "#lobby" ? "lobby" : "home" });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const startSearch = useCallback((ranked: boolean, tier?: BotTier) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const skip = new AbortController();
    skipRef.current = skip;
    setCpuAt(null);
    setScreen({ id: "search", ranked, tier });
    const st = useArenaStore.getState();
    const me = st.profile;
    if (!ranked && tier) {
      setStatus("Chalking the ropes, sweeping the mat…");
      window.setTimeout(() => {
        if (ac.signal.aborted) return;
        const ticket = practiceTicket(me, tier);
        setScreen({ id: "versus", bout: { ticket, ranked: false, venue: arenaFor(st.career.trophies), tier } });
      }, 1100);
      return;
    }
    setStatus("Lacing up gloves…");
    searchMatch({
      me,
      stats: st.publicStats(),
      clientId: st.clientId,
      recentWpm: st.recentWpm(),
      signal: ac.signal,
      skip: skip.signal,
      onStatus: setStatus,
      onQueued: (at) => { if (!ac.signal.aborted) setCpuAt(at); },
    }).then(
      (ticket) => {
        if (ac.signal.aborted) { ticket.link?.close(); return; }
        // Venue: the higher-ranked fighter's home arena.
        const theirs = ticket.opponent.stats?.trophies ?? 0;
        const venue = arenaFor(Math.max(st.career.trophies, theirs));
        setScreen({ id: "versus", bout: { ticket, ranked: true, venue } });
      },
      () => { /* aborted */ },
    );
  }, []);

  const fightCpuNow = useCallback(() => skipRef.current?.abort(), []);

  const cancelSearch = useCallback(() => {
    abortRef.current?.abort();
    setScreen({ id: "lobby" });
  }, []);

  const goFight = useCallback((skipTo?: number) => {
    setScreen((s) => {
      if (s.id !== "versus") return s;
      const bout = skipTo ? { ...s.bout, ticket: { ...s.bout.ticket, startsAt: skipTo } } : s.bout;
      return { id: "fight", bout, key: ++fightKey.current };
    });
  }, []);

  const onExit = useCallback((to: ExitTo) => {
    setScreen((s) => {
      if (to === "again" && s.id === "fight") {
        const { ranked, tier } = s.bout;
        queueMicrotask(() => startSearch(ranked, tier));
        return s;
      }
      return { id: to === "home" ? "home" : "lobby" };
    });
  }, [startSearch]);

  const profile = useArenaStore((s) => s.profile);
  const career = useArenaStore((s) => s.career);

  return (
    <div className="arena-root">
      {screen.id === "home" && (
        <Home onEnter={() => setScreen({ id: "lobby" })} onPractice={() => setScreen({ id: "lobby" })} />
      )}
      {screen.id === "lobby" && (
        <Lobby
          onBack={() => setScreen({ id: "home" })}
          onFind={() => startSearch(true)}
          onPractice={(tier) => startSearch(false, tier)}
        />
      )}
      {screen.id === "search" && <Searching ranked={screen.ranked} status={status} cpuAt={cpuAt} arenaName={arenaFor(career.trophies).name} onCancel={cancelSearch} onSkip={fightCpuNow} />}
      {screen.id === "versus" && (
        <Versus
          me={profile}
          career={career}
          opponent={screen.bout.ticket.opponent}
          venue={screen.bout.venue}
          ranked={screen.bout.ranked}
          startsAt={screen.bout.ticket.startsAt}
          onDone={goFight}
        />
      )}
      {screen.id === "fight" && (
        <Fight
          key={screen.key}
          match={screen.bout.ticket}
          me={profile}
          ranked={screen.bout.ranked}
          venue={screen.bout.venue}
          onExit={onExit}
        />
      )}
    </div>
  );
}

