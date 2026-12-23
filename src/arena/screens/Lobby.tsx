import { useEffect, useRef, useState } from "react";
import { ArenaCanvas } from "../components/ArenaCanvas";
import type { PortraitScene } from "../render/scene";
import { lite } from "../lib/color";
import { BOT_TIERS, CORNER_COLORS, SPORTS, STYLES, type BotTier } from "../game/rules";
import { SportIcon } from "../components/ui";
import { useArenaStore } from "../store/useArenaStore";
import { ArenaBadge, ArenaProgress, CareerGrid, CreatorCredit, Logo, SoundMixer } from "../components/ui";
import { warmCrowd } from "../lib/sfx";
import { Leaderboard } from "../components/Leaderboard";
import { submitStats } from "../net/leaderboard";
import type { Invite } from "../ArenaApp";

export function Lobby({
  scene, onBack, onFind, onPractice, onChallenge, onTagTeam, invite, onAcceptInvite, onDismissInvite, notice, onDismissNotice,
}: {
  scene: PortraitScene;
  onBack: () => void;
  onFind: () => void;
  onPractice: (tier: BotTier) => void;
  onChallenge: () => void;
  /** Open a 2v2 tag team room (invite link). */
  onTagTeam: () => void;
  /** Set when the player arrived through a friend's duel or tag team link. */
  invite: Invite | null;
  onAcceptInvite: () => void;
  onDismissInvite: () => void;
  notice: string | null;
  onDismissNotice: () => void;
}) {
  const profile = useArenaStore((s) => s.profile);
  const setProfile = useArenaStore((s) => s.setProfile);
  const career = useArenaStore((s) => s.career);
  const history = useArenaStore((s) => s.history);
  const [tierId, setTierId] = useState("brawler");
  const [touched, setTouched] = useState(false);
  const tier = BOT_TIERS.find((t) => t.id === tierId) ?? BOT_TIERS[1]!;

  // Keep the fighter clear of the name plate.
  const plate = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = plate.current!;
    const fit = () => { scene.keepClear({ top: 0.02, right: 0, bottom: (el.offsetHeight / (el.parentElement?.clientHeight || 1)) * 0.8, left: 0 }); };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el); if (el.parentElement) ro.observe(el.parentElement);
    return () => ro.disconnect();
  }, [scene]);
  // Pre-render the crowd audio while the player sets up (no sound plays yet).
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 400));
    idle(() => void warmCrowd());
  }, []);
  // Keep your leaderboard entry (name, colour, record) in sync.
  useEffect(() => { submitStats(); }, [profile.name, profile.color, profile.style]);
  // Arriving from an invite link: put the name field first in line.
  useEffect(() => { if (invite) document.getElementById("fighter-name")?.focus(); }, [invite]);

  const nameOk = profile.name.trim().length >= 2;
  const showErr = touched && !nameOk;
  const go = (fn: () => void) => {
    setTouched(true);
    if (!nameOk) { document.getElementById("fighter-name")?.focus(); return; }
    fn();
  };

  return (
    <div className="min-h-screen lg:h-dvh lg:overflow-hidden grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] a-enter">
      {/* Left: who are you */}
      <div className="px-5 md:px-12 py-6 flex flex-col lg:h-dvh lg:overflow-y-auto overscroll-contain" data-lobby-scroll>
        <div className="flex items-center justify-between gap-3">
          <Logo onClick={onBack} />
          <SoundMixer />
        </div>

        <div className="mt-8 max-w-xl w-full">
          {invite && (
            <div className="a-card p-5 mb-7 !border-[var(--red)]" role="status">
              <div className="a-display text-2xl">{invite.kind === "team" ? "You're invited to a tag team" : "You've been challenged"}</div>
              <p className="mt-1 a-muted">
                {invite.kind === "team"
                  ? "A friend opened a 2v2 tag team room. Set your fighter below, then join."
                  : "A friend sent you a private duel. Set your fighter below, then accept."}
              </p>
              <div className="mt-3 flex gap-3 flex-wrap">
                <button type="button" className="a-btn a-btn-sm a-btn-ghost" onClick={onDismissInvite}>No thanks</button>
              </div>
            </div>
          )}
          {notice && (
            <div className="a-card p-4 mb-6 flex items-start justify-between gap-3" role="alert">
              <p>{notice}</p>
              <button type="button" className="a-chip !min-h-0 !py-0.5" onClick={onDismissNotice}>Dismiss</button>
            </div>
          )}
          <h1 className="a-title text-5xl md:text-6xl">Your fighter</h1>

          <div className="mt-7">
            <label className="a-label" htmlFor="fighter-name">Fighter name</label>
            <input
              id="fighter-name"
              className="a-input"
              value={profile.name}
              maxLength={18}
              autoComplete="nickname"
              placeholder="e.g. Keyboard Kid"
              onChange={(e) => setProfile({ name: e.target.value.replace(/[^\p{L}\p{N} _.\-!?']/gu, "") })}
              onBlur={() => setTouched(true)}
              aria-invalid={showErr}
              aria-describedby="name-hint"
            />
            <p id="name-hint" className={`mt-1.5 text-sm ${showErr ? "text-[var(--red-text)]" : "a-muted"}`}>
              {showErr ? "Your fighter needs a name (at least 2 characters)." : "Shown on your name card when you walk out."}
            </p>
          </div>

          <div className="mt-7">
            <span className="a-label" id="color-label">Corner colour</span>
            <div role="radiogroup" aria-labelledby="color-label" className="flex flex-wrap gap-3">
              {CORNER_COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="radio"
                  aria-checked={profile.color === c.hex}
                  aria-label={c.label}
                  title={c.label}
                  className="a-swatch"
                  style={{ background: c.hex }}
                  onClick={() => setProfile({ color: c.hex })}
                />
              ))}
            </div>
          </div>

          <div className="mt-7">
            <span className="a-label" id="sport-label">Sport</span>
            <div role="radiogroup" aria-labelledby="sport-label" className="grid grid-cols-2 gap-2">
              {SPORTS.map((sp) => (
                <button
                  key={sp.id}
                  type="button"
                  role="radio"
                  aria-checked={profile.sport === sp.id}
                  className="a-chip text-left !p-3"
                  onClick={() => setProfile({ sport: sp.id })}
                >
                  <div className="flex items-center gap-2"><SportIcon sport={sp.id} className="w-6 h-6 shrink-0" /><span className="a-display text-lg">{sp.label}</span></div>
                  <div className="text-sm a-muted leading-snug mt-1">{sp.blurb}</div>
                </button>
              ))}
            </div>
            <p className="text-sm a-muted mt-1.5">Online, the sport follows whoever has been waiting longest.</p>
          </div>

          <div className="mt-7">
            <span className="a-label" id="style-label">Fighting style</span>
            <div role="radiogroup" aria-labelledby="style-label" className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {STYLES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={profile.style === s.id}
                  className="a-chip text-left !p-3"
                  onClick={() => setProfile({ style: s.id })}
                >
                  <div className="a-display text-lg">{s.label}</div>
                  <div className="text-sm a-muted leading-snug">{s.blurb}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="mt-7">
            <label className="a-label" htmlFor="catchphrase">Your line before the fight <span className="a-muted font-normal">(optional)</span></label>
            <input
              id="catchphrase"
              className="a-input"
              value={profile.catchphrase}
              maxLength={48}
              placeholder="My backspace key is for decoration."
              onChange={(e) => setProfile({ catchphrase: e.target.value })}
            />
          </div>

          {/* Actions: always on screen while you scroll the form, so a returning
              player is one click from a fight. */}
          <div className="sticky bottom-0 z-10 mt-6 -mx-3 px-3 pt-3 pb-4 bg-[var(--bg)] border-t border-[var(--line)] flex flex-col gap-3">
            {invite ? (
              <button type="button" className="a-btn a-btn-red a-btn-lg w-full" onClick={() => go(onAcceptInvite)}>{invite.kind === "team" ? "Join the tag team" : "Accept the duel"}</button>
            ) : (
              <button type="button" className="a-btn a-btn-red a-btn-lg w-full" onClick={() => go(onFind)}>Find an opponent</button>
            )}
            <div className="grid grid-cols-2 gap-3">
              <button type="button" className="a-btn a-btn-sm" onClick={() => go(onChallenge)} title="A private 1v1 by invite link">
                Duel a friend
              </button>
              <button type="button" className="a-btn a-btn-sm" onClick={() => go(onTagTeam)} title="Invite friends, fill empty slots with CPUs">
                Tag team 2 v 2
              </button>
            </div>
          </div>
          <div className="mt-4">
            <div className="a-card p-4">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <span className="a-display text-xl">Practice vs CPU</span>
                <span className="a-muted text-sm">Doesn't affect trophies</span>
              </div>
              <div role="radiogroup" aria-label="CPU difficulty" className="mt-3 flex flex-wrap gap-2">
                {BOT_TIERS.map((t) => (
                  <button key={t.id} type="button" role="radio" aria-checked={tierId === t.id} className="a-chip" onClick={() => setTierId(t.id)}>
                    {t.label} <span className="a-muted text-sm a-num">{t.wpm} wpm</span>
                  </button>
                ))}
              </div>
              <div className="mt-3 flex items-center justify-between gap-3 flex-wrap">
                <span className="a-muted">{tier.blurb}</span>
                <button type="button" className="a-btn a-btn-sm" onClick={() => go(() => onPractice(tier))}>
                  Start practice
                </button>
              </div>
            </div>
          </div>

          {/* Career */}
          <div className="mt-10 a-card p-5">
            <div className="flex items-center justify-between mb-3">
              <span className="a-display text-xl">Your record</span>
              <ArenaBadge trophies={career.trophies} />
            </div>
            <CareerGrid career={career} />
            <div className="mt-4"><ArenaProgress trophies={career.trophies} /></div>
            {history.length > 0 && (
              <div className="mt-4 flex items-center gap-1.5 flex-wrap" aria-label="Recent results">
                <span className="a-muted text-base mr-1">Last bouts:</span>
                {history.slice(0, 10).map((h) => (
                  <span
                    key={h.at}
                    title={`${h.outcome} vs ${h.opponent}${h.ranked ? "" : " (practice)"}: ${h.wpm} wpm`}
                    className={`a-badge ${h.outcome === "win" ? "a-badge-win" : h.outcome === "loss" ? "a-badge-loss" : ""}`}
                  >
                    {h.outcome === "win" ? "W" : h.outcome === "loss" ? "L" : "D"}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Arena leaderboard */}
          <div className="mt-8"><Leaderboard /></div>
        </div>
        <footer className="mt-auto pt-10 text-base a-muted"><CreatorCredit /></footer>
      </div>

      {/* Right: the fighter */}
      <aside className={`relative min-h-[70svh] lg:h-dvh overflow-hidden bg-black ${invite ? "" : "max-lg:order-first"}`}>
        <ArenaCanvas scene={scene} fill label={`${profile.name || "Your fighter"} warming up`} />
        <div ref={plate} className="absolute inset-x-0 bottom-0 px-6 md:px-10 pb-7 pt-16 bg-gradient-to-t from-black via-black/70 to-transparent">
          <div className="a-title text-5xl md:text-7xl break-words">{profile.name.trim() || "Your name"}</div>
          <div className="h-1.5 mt-3 w-full max-w-md" style={{ background: profile.color }} />
          <div className="mt-3 text-lg">
            <span style={{ color: lite(profile.color) }}>{STYLES.find((s) => s.id === profile.style)?.label}</span>, {SPORTS.find((s) => s.id === profile.sport)?.label.toLowerCase()}, {career.wins} {career.wins === 1 ? "win" : "wins"}, {career.losses} {career.losses === 1 ? "loss" : "losses"}
          </div>
          {profile.catchphrase.trim() && <div className="mt-1 text-lg text-[#c9cbd1]">“{profile.catchphrase.trim()}”</div>}
        </div>
      </aside>
    </div>
  );
}
