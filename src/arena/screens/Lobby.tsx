import { useEffect, useState } from "react";
import { ArenaCanvas } from "../components/ArenaCanvas";
import { ShowcaseScene } from "../render/scene";
import { BOT_TIERS, INK_COLORS, SPORTS, STYLES, type BotTier } from "../game/rules";
import { SportIcon } from "../components/ui";
import { useArenaStore } from "../store/useArenaStore";
import { ArenaBadge, ArenaProgress, CareerGrid, CreatorCredit, Logo, SoundMixer } from "../components/ui";
import { warmCrowd } from "../lib/sfx";
import { Leaderboard } from "../components/Leaderboard";
import { submitStats } from "../net/leaderboard";
import type { Invite } from "../ArenaApp";

export function Lobby({
  onBack, onFind, onPractice, onChallenge, onTagTeam, invite, onAcceptInvite, onDismissInvite, notice, onDismissNotice,
}: {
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

  // Created once; colour/style changes are pushed into it below.
  const [scene] = useState(() => new ShowcaseScene({ color: profile.color, style: profile.style, sport: profile.sport, width: 520, height: 640 }));
  useEffect(() => { scene.setColor(profile.color); }, [profile.color, scene]);
  useEffect(() => { scene.setStyle(profile.style); }, [profile.style, scene]);
  useEffect(() => { scene.setSport(profile.sport); }, [profile.sport, scene]);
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
    <div className="min-h-screen lg:h-dvh lg:overflow-hidden grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] a-enter">
      {/* Left: who are you */}
      <div className="px-5 md:px-12 py-6 flex flex-col lg:h-dvh lg:overflow-y-auto overscroll-contain" data-lobby-scroll>
        <div className="flex items-center justify-between gap-3">
          <Logo onClick={onBack} />
          <SoundMixer />
        </div>

        <div className="mt-8 max-w-xl w-full a-stagger">
          {invite && (
            <div className="a-sticky p-4 mb-6 a-tilt-l" role="status">
              <div className="a-display text-2xl">{invite.kind === "team" ? "👥 You're invited to a tag team!" : "⚔ You've been challenged!"}</div>
              <p className="text-lg">
                {invite.kind === "team"
                  ? "A friend opened a 2v2 tag team room. Set your fighter below, then join."
                  : "A friend sent you a private duel. Set your fighter below, then accept."}
              </p>
              <div className="mt-3 flex gap-3 flex-wrap">
                <button type="button" className="a-btn a-btn-red" onClick={() => go(onAcceptInvite)}>{invite.kind === "team" ? "Join the tag team" : "Accept the duel"}</button>
                <button type="button" className="a-btn a-btn-sm a-btn-ghost" onClick={onDismissInvite}>No thanks</button>
              </div>
            </div>
          )}
          {notice && (
            <div className="a-card a-card-flat p-4 mb-6 flex items-start justify-between gap-3" role="alert" style={{ background: "#fff1f2" }}>
              <p className="text-lg">{notice}</p>
              <button type="button" className="a-chip !py-0.5" onClick={onDismissNotice} aria-label="Dismiss">✕</button>
            </div>
          )}
          <h1 className="a-display text-4xl md:text-5xl">Who's stepping <span className="a-hl">into the ring?</span></h1>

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
            <p id="name-hint" className={`mt-1 text-base ${showErr ? "text-[var(--red)]" : "a-muted"}`}>
              {showErr ? "Your fighter needs a name (at least 2 characters)." : "This is what the announcer yells."}
            </p>
          </div>

          <div className="mt-5">
            <span className="a-label" id="ink-label">Ink colour</span>
            <div role="radiogroup" aria-labelledby="ink-label" className="flex flex-wrap gap-3">
              {INK_COLORS.map((c) => (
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

          <div className="mt-5">
            <span className="a-label" id="sport-label">Sport</span>
            <div role="radiogroup" aria-labelledby="sport-label" className="grid grid-cols-3 gap-3">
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
                  <div className="text-sm a-muted leading-tight mt-1">{sp.blurb}</div>
                </button>
              ))}
            </div>
            <p className="text-sm a-muted mt-1">Online, the venue follows whoever has been waiting longest. Damage rules are identical in every sport.</p>
          </div>

          <div className="mt-5">
            <span className="a-label" id="style-label">Fighting style</span>
            <div role="radiogroup" aria-labelledby="style-label" className="grid grid-cols-3 gap-3">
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
                  <div className="text-sm a-muted leading-tight">{s.blurb}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="mt-5">
            <label className="a-label" htmlFor="catchphrase">Trash talk <span className="a-muted font-normal">(optional)</span></label>
            <input
              id="catchphrase"
              className="a-input !text-lg"
              value={profile.catchphrase}
              maxLength={48}
              placeholder="My backspace key is for decoration."
              onChange={(e) => setProfile({ catchphrase: e.target.value })}
            />
          </div>

          {/* Actions */}
          <div className="mt-8 flex flex-col gap-5">
            <button type="button" className="a-btn a-btn-red a-btn-lg w-full" onClick={() => go(onFind)}>
              ⚔ Find an opponent
            </button>
            <button type="button" className="a-btn a-btn-blue w-full" onClick={() => go(onChallenge)}>
              🤝 Challenge a friend <span className="text-sm opacity-90">(private link)</span>
            </button>
            <button type="button" className="a-btn a-btn-hl w-full" onClick={() => go(onTagTeam)}>
              👥 Tag team 2v2 <span className="text-sm opacity-80">(invite friends, fill gaps with CPUs)</span>
            </button>
            <div className="a-card a-card-flat p-4">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <span className="a-display text-lg">Practice vs CPU</span>
                <span className="a-muted text-base">doesn't affect trophies</span>
              </div>
              <div role="radiogroup" aria-label="CPU difficulty" className="mt-3 flex flex-wrap gap-2">
                {BOT_TIERS.map((t) => (
                  <button key={t.id} type="button" role="radio" aria-checked={tierId === t.id} className="a-chip" onClick={() => setTierId(t.id)}>
                    {t.label} <span className="a-muted text-sm">~{t.wpm}</span>
                  </button>
                ))}
              </div>
              <div className="mt-3 flex items-center justify-between gap-3 flex-wrap">
                <span className="a-muted">{tier.blurb}</span>
                <button type="button" className="a-btn a-btn-sm a-btn-hl" onClick={() => go(() => onPractice(tier))}>
                  Practice →
                </button>
              </div>
            </div>
          </div>

          {/* Career */}
          <div className="mt-10 a-card a-card-flat p-5">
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
                    className="a-badge !px-1.5"
                    style={{ background: h.outcome === "win" ? "#bbf7d0" : h.outcome === "loss" ? "#fecdd3" : "#e5e7eb" }}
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
      <aside className="relative min-h-[60vh] lg:h-dvh border-t-[3px] lg:border-t-0 lg:border-l-[3px] border-[var(--ink)] bg-[#fff8e1] flex flex-col items-center justify-center px-6 py-6 overflow-hidden">
        <div className="absolute inset-0 pointer-events-none opacity-60" style={{ backgroundImage: "radial-gradient(circle at 50% 70%, rgba(255,228,92,.55), transparent 60%)" }} />
        <div className="relative w-full" style={{ maxWidth: "min(520px, calc((100dvh - 240px) * 0.8125))" }}>
          <ArenaCanvas scene={scene} label={`${profile.name || "Your fighter"} shadow-boxing`} />
        </div>
        <div className="relative -mt-6 text-center a-card px-8 py-4 a-tilt-l max-w-[90%]">
          <div className="a-display text-3xl md:text-4xl break-words" style={{ color: profile.color }}>
            {profile.name.trim() || "???"}
          </div>
          <div className="a-muted text-lg">
            {SPORTS.find((s) => s.id === profile.sport)?.label} · {STYLES.find((s) => s.id === profile.style)?.label} · {career.wins}W–{career.losses}L
          </div>
          <div className="mt-2 flex justify-center"><ArenaBadge trophies={career.trophies} /></div>
          {profile.catchphrase.trim() && <div className="mt-1 text-lg italic">“{profile.catchphrase.trim()}”</div>}
        </div>
      </aside>
    </div>
  );
}
