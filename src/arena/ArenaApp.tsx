import { useCallback, useEffect, useRef, useState } from "react";
import "./arena.css";
import { Home } from "./screens/Home";
import { Lobby } from "./screens/Lobby";
import { Searching } from "./screens/Searching";
import { Versus } from "./screens/Versus";
import { Fight, type ExitTo } from "./screens/Fight";
import { TagTeam } from "./screens/TagTeam";
import { closestTier, COUNTDOWN_MS, isDuelCode, newDuelCode, practiceTicket, searchMatch, type MatchTicket, type Opponent } from "./net/matchmaking";
import { arenaFor, type ArenaInfo, type BotTier } from "./game/rules";
import { boutScene, PortraitScene, type ArenaScene } from "./render/scene";
import { useArenaStore } from "./store/useArenaStore";

/* ═══════════════════════════════════════════════════════════════════
   KeyKO: screen flow
   home → lobby → searching → versus (ring walks) → fight (+ result card)
   Modes: ranked (real player, else an arena CPU), practice (chosen CPU
   tier, straight to the ring walks), friendly duels via a private invite link (?duel=CODE), and
   2v2 tag team rooms via an invite link (?team=CODE).
   ═══════════════════════════════════════════════════════════════════ */

type Bout = { ticket: MatchTicket; ranked: boolean; venue: ArenaInfo; tier?: BotTier; duel?: string; /** One scene from the entrance to the final bell. */ scene: ArenaScene };

/** `intro`: show the ring walks first, up to the 3-2-1. */
function makeBout(b: Omit<Bout, "scene">, intro = true): Bout {
  const { ticket, venue } = b;
  return { ...b, scene: boutScene({ left: useArenaStore.getState().profile, right: ticket.opponent, sport: ticket.sport, venue, introUntil: intro ? ticket.startsAt - COUNTDOWN_MS : undefined }) };
}
type Screen =
  | { id: "home" }
  | { id: "lobby" }
  /** `cpuAt`: performance.now() time a CPU steps in, once queued. No `duel` code = ranked. */
  | { id: "search"; duel?: string; status: string; cpuAt: number | null }
  | { id: "versus"; bout: Bout }
  | { id: "fight"; bout: Bout }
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
  const [screen, setScreen] = useState<Screen>(() => ({ id: invite || location.hash === "#lobby" ? "lobby" : "home" }));
  const [notice, setNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const skipRef = useRef<AbortController | null>(null);
  const screenRef = useRef(screen);
  useEffect(() => { screenRef.current = screen; }, [screen]);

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

  // Keep the browser Back button useful between home and lobby (home's own
  // section links, like #faq, are left alone).
  useEffect(() => {
    const atLobby = location.hash === "#lobby";
    if (screen.id !== "home" && !atLobby) history.pushState(null, "", "#lobby");
    else if (screen.id === "home" && atLobby) history.pushState(null, "", location.pathname + location.search);
  }, [screen.id]);
  useEffect(() => {
    const onPop = () => {
      abortRef.current?.abort();
      setScreen({ id: location.hash === "#lobby" ? "lobby" : "home" });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  /** A CPU bout on this device: no search, and a rematch skips the intro too. */
  const startPractice = useCallback((tier: BotTier, rematch?: Opponent) => {
    abortRef.current?.abort();
    setNotice(null);
    const { profile, career } = useArenaStore.getState();
    const bout = makeBout({ ticket: practiceTicket(profile, tier, rematch), ranked: false, venue: arenaFor(career.trophies), tier }, !rematch);
    setScreen({ id: rematch ? "fight" : "versus", bout });
  }, []);

  /** Look for a real opponent: ranked, or the friend holding the same duel code. */
  const startSearch = useCallback((duel?: string) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const skip = new AbortController();
    skipRef.current = skip;
    setNotice(null);
    setScreen({ id: "search", duel, status: duel ? "Opening a private ring…" : "Warming up backstage…", cpuAt: null });
    const update = (p: { status?: string; cpuAt?: number }) => {
      if (!ac.signal.aborted) setScreen((s) => (s.id === "search" ? { ...s, ...p } : s));
    };
    const st = useArenaStore.getState();
    searchMatch({
      me: st.profile,
      stats: st.publicStats(),
      clientId: st.clientId,
      signal: ac.signal,
      skip: skip.signal,
      room: duel,
      onStatus: (status) => update({ status }),
      onQueued: (cpuAt) => update({ cpuAt }),
    }).then(
      (ticket) => {
        if (ac.signal.aborted) { ticket.link?.close(); return; }
        // Venue: the higher-ranked fighter's home arena.
        const theirs = ticket.opponent.stats?.trophies ?? 0;
        const venue = arenaFor(Math.max(st.career.trophies, theirs));
        // Friendly duels never move trophies.
        setScreen({ id: "versus", bout: makeBout({ ticket, ranked: !duel, venue, duel }) });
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

  const challengeFriend = useCallback(() => startSearch(newDuelCode()), [startSearch]);

  const acceptInvite = useCallback(() => {
    if (!invite) return;
    const { kind, code } = invite;
    setInvite(null);
    // Drop ?duel= / ?team= from the address bar so a reload doesn't re-join.
    try { history.replaceState(null, "", location.pathname + "#lobby"); } catch { /* ignore */ }
    if (kind === "team") { setNotice(null); setScreen({ id: "team", code, create: false }); }
    else startSearch(code);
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

  const goFight = useCallback((skipTo?: number) => {
    const cur = screenRef.current;
    if (cur.id !== "versus") return;
    // Skipping a server-run CPU's intro: the referee moves its bell up too
    // (to just before ours), so the bout stays in sync.
    if (skipTo) cur.bout.ticket.link?.skip?.();
    setScreen({ id: "fight", bout: skipTo ? { ...cur.bout, ticket: { ...cur.bout.ticket, startsAt: skipTo } } : cur.bout });
  }, []);

  const onExit = useCallback((to: ExitTo) => {
    const cur = screenRef.current;
    if (to !== "again" || cur.id !== "fight") { setScreen({ id: to === "home" ? "home" : "lobby" }); return; }
    const { ticket, tier, duel } = cur.bout;
    if (tier) startPractice(tier, ticket.opponent);
    // A duel rematch reuses the same private code, so both friends meet again.
    else startSearch(duel);
  }, [startSearch, startPractice]);

  /** From the home page: straight into the ring against a CPU near your speed. */
  const quickFight = useCallback(() => {
    const st = useArenaStore.getState();
    // First visit: fight now, pick a real name later in the lobby.
    if (st.profile.name.trim().length < 2) st.setProfile({ name: "Rookie" });
    startPractice(closestTier(st.recentWpm() || 40));
  }, [startPractice]);

  const profile = useArenaStore((s) => s.profile);
  const career = useArenaStore((s) => s.career);
  // Your fighter backstage: the lobby and the search screen show the same one.
  const [portrait] = useState(() => new PortraitScene({ color: profile.color, style: profile.style, sport: profile.sport }));
  useEffect(() => { portrait.set({ color: profile.color, style: profile.style, sport: profile.sport, grand: arenaFor(career.trophies).id >= 3 }); }, [portrait, profile, career.trophies]);

  return (
    <div className="arena-root">
      {screen.id === "home" && (
        <Home onEnter={() => setScreen({ id: "lobby" })} onPractice={quickFight} />
      )}
      {screen.id === "lobby" && (
        <Lobby
          scene={portrait}
          onBack={() => setScreen({ id: "home" })}
          onFind={() => startSearch()}
          onPractice={startPractice}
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
          scene={portrait}
          duel={screen.duel}
          status={screen.status}
          cpuAt={screen.cpuAt}
          arenaName={arenaFor(career.trophies).name}
          onCancel={cancelSearch}
          onSkip={fightCpuNow}
        />
      )}
      {screen.id === "versus" && (
        <Versus
          me={profile}
          scene={screen.bout.scene}
          career={career}
          opponent={screen.bout.ticket.opponent}
          venue={screen.bout.venue}
          sport={screen.bout.ticket.sport}
          ranked={screen.bout.ranked}
          duel={!!screen.bout.duel}
          startsAt={screen.bout.ticket.startsAt}
          link={screen.bout.ticket.link}
          onDone={goFight}
        />
      )}
      {screen.id === "fight" && (
        <Fight
          key={screen.bout.ticket.startsAt}
          scene={screen.bout.scene}
          match={screen.bout.ticket}
          me={profile}
          ranked={screen.bout.ranked}
          duel={!!screen.bout.duel}
          onExit={onExit}
        />
      )}
      {screen.id === "team" && (
        <TagTeam key={screen.code} code={screen.code} create={screen.create} onExit={leaveTagTeam} />
      )}
    </div>
  );
}
