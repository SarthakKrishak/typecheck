import { useCallback, useEffect, useRef, useState } from "react";
import "./arena.css";
import { Home } from "./screens/Home";
import { Lobby } from "./screens/Lobby";
import { Searching } from "./screens/Searching";
import { Versus } from "./screens/Versus";
import { Fight, type ExitTo } from "./screens/Fight";
import { TagTeam } from "./screens/TagTeam";
import { isDuelCode, newDuelCode, practiceTicket, searchMatch, type MatchTicket } from "./net/matchmaking";
import { arenaFor, type ArenaInfo, type BotTier } from "./game/rules";
import { useArenaStore } from "./store/useArenaStore";

/* ═══════════════════════════════════════════════════════════════════
   KeyKO: screen flow
   home → lobby → searching (swords) → versus → fight (+ result card)
   Modes: ranked (real player, else an arena CPU), practice (chosen CPU
   tier), friendly duels via a private invite link (?duel=CODE), and
   2v2 tag team rooms via an invite link (?team=CODE).
   ═══════════════════════════════════════════════════════════════════ */

type Bout = { ticket: MatchTicket; ranked: boolean; venue: ArenaInfo; tier?: BotTier; duel?: string };
type Screen =
  | { id: "home" }
  | { id: "lobby" }
  | { id: "search"; ranked: boolean; tier?: BotTier; duel?: string }
  | { id: "versus"; bout: Bout }
  | { id: "fight"; bout: Bout; key: number }
  | { id: "team"; code: string; create: boolean };

export type Invite = { kind: "duel" | "team"; code: string };

function readInvite(): Invite | null {
  try {
    const q = new URLSearchParams(location.search);
    const duel = q.get("duel")?.trim().toUpperCase();
    if (isDuelCode(duel)) return { kind: "duel", code: duel };
    const team = q.get("team")?.trim().toUpperCase();
    if (isDuelCode(team)) return { kind: "team", code: team };
    return null;
  } catch {
    return null;
  }
}

export default function ArenaApp() {
  const [invite, setInvite] = useState<Invite | null>(readInvite);
  const [screen, setScreen] = useState<Screen>(() => ({ id: readInvite() || location.hash === "#lobby" ? "lobby" : "home" }));
  const [status, setStatus] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const skipRef = useRef<AbortController | null>(null);
  const [cpuAt, setCpuAt] = useState<number | null>(null);
  const fightKey = useRef(0);

  useEffect(() => {
    document.documentElement.dataset.app = "arena";
    const prevTitle = document.title;
    document.title = "KeyKO: type to fight";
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
      history.pushState(null, "", (want || location.pathname) + (want ? "" : location.search));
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

  const startSearch = useCallback((ranked: boolean, tier?: BotTier, duel?: string) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const skip = new AbortController();
    skipRef.current = skip;
    setCpuAt(null);
    setNotice(null);
    setScreen({ id: "search", ranked, tier, duel });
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
    setStatus(duel ? "Opening a private ring…" : "Lacing up gloves…");
    searchMatch({
      me,
      stats: st.publicStats(),
      clientId: st.clientId,
      recentWpm: st.recentWpm(),
      signal: ac.signal,
      skip: skip.signal,
      room: duel,
      onStatus: setStatus,
      onQueued: (at) => { if (!ac.signal.aborted) setCpuAt(at); },
    }).then(
      (ticket) => {
        if (ac.signal.aborted) { ticket.link?.close(); return; }
        // Venue: the higher-ranked fighter's home arena.
        const theirs = ticket.opponent.stats?.trophies ?? 0;
        const venue = arenaFor(Math.max(st.career.trophies, theirs));
        // Friendly duels never move trophies.
        setScreen({ id: "versus", bout: { ticket, ranked: !duel, venue, duel } });
      },
      (e: unknown) => {
        if (ac.signal.aborted) return;
        const msg = (e as Error)?.message;
        setNotice(
          msg === "duel-timeout" ? "Your friend didn't show up within 5 minutes. Send the link again any time."
            : msg === "duel-offline" ? "Friend duels need the arena server, and it couldn't be reached. Try again in a moment."
              : "Something went wrong finding a match. Please try again.",
        );
        setScreen({ id: "lobby" });
      },
    );
  }, []);

  const fightCpuNow = useCallback(() => skipRef.current?.abort(), []);

  const cancelSearch = useCallback(() => {
    abortRef.current?.abort();
    setScreen({ id: "lobby" });
  }, []);

  const challengeFriend = useCallback(() => startSearch(false, undefined, newDuelCode()), [startSearch]);

  const acceptInvite = useCallback(() => {
    if (!invite) return;
    const { kind, code } = invite;
    setInvite(null);
    // Drop ?duel= / ?team= from the address bar so a reload doesn't re-join.
    try { history.replaceState(null, "", location.pathname + "#lobby"); } catch { /* ignore */ }
    if (kind === "team") { setNotice(null); setScreen({ id: "team", code, create: false }); }
    else startSearch(false, undefined, code);
  }, [invite, startSearch]);

  const startTagTeam = useCallback(() => {
    abortRef.current?.abort();
    setNotice(null);
    setScreen({ id: "team", code: newDuelCode(), create: true });
  }, []);

  const leaveTagTeam = useCallback((msg?: string) => {
    setNotice(msg ?? null);
    setScreen({ id: "lobby" });
  }, []);

  const dismissInvite = useCallback(() => {
    setInvite(null);
    try { history.replaceState(null, "", location.pathname + "#lobby"); } catch { /* ignore */ }
  }, []);

  const screenRef = useRef(screen);
  useEffect(() => { screenRef.current = screen; }, [screen]);
  const goFight = useCallback((skipTo?: number) => {
    const cur = screenRef.current;
    // Skipping a server-run CPU's intro: the referee moves its bell up too
    // (to just before ours), so the bout stays in sync.
    if (skipTo && cur.id === "versus") cur.bout.ticket.link?.skip?.();
    setScreen((s) => {
      if (s.id !== "versus") return s;
      const bout = skipTo ? { ...s.bout, ticket: { ...s.bout.ticket, startsAt: skipTo } } : s.bout;
      return { id: "fight", bout, key: ++fightKey.current };
    });
  }, []);

  const onExit = useCallback((to: ExitTo) => {
    setScreen((s) => {
      if (to === "again" && s.id === "fight") {
        const { ranked, tier, duel } = s.bout;
        // A duel rematch reuses the same private code, so both friends meet again.
        queueMicrotask(() => startSearch(ranked, tier, duel));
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
          onChallenge={challengeFriend}
          onTagTeam={startTagTeam}
          invite={invite}
          onAcceptInvite={acceptInvite}
          onDismissInvite={dismissInvite}
          notice={notice}
          onDismissNotice={() => setNotice(null)}
        />
      )}
      {screen.id === "search" && (
        <Searching
          ranked={screen.ranked}
          duel={screen.duel}
          status={status}
          cpuAt={cpuAt}
          arenaName={arenaFor(career.trophies).name}
          onCancel={cancelSearch}
          onSkip={fightCpuNow}
        />
      )}
      {screen.id === "versus" && (
        <Versus
          me={profile}
          career={career}
          opponent={screen.bout.ticket.opponent}
          venue={screen.bout.venue}
          sport={screen.bout.ticket.sport}
          ranked={screen.bout.ranked}
          duel={!!screen.bout.duel}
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
          duel={!!screen.bout.duel}
          venue={screen.bout.venue}
          onExit={onExit}
        />
      )}
      {screen.id === "team" && (
        <TagTeam key={screen.code} code={screen.code} create={screen.create} onExit={leaveTagTeam} />
      )}
    </div>
  );
}
