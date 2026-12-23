import { useEffect, useState, type CSSProperties } from "react";
import { SEARCH_MS } from "../net/matchmaking";
import { SoundMixer } from "../components/ui";
import { ArenaCanvas } from "../components/ArenaCanvas";
import type { PortraitScene } from "../render/scene";

const TIPS = [
  "Clean words build combos. A wrong key resets yours.",
  "Every 10th clean word in a row is a special.",
  "Longer words hit harder. Don't fear the big ones.",
  "A misspelled word costs you 3 health.",
  "Accuracy beats panic. Slow is smooth, smooth is fast.",
  "K.O. wins earn 6 bonus trophies.",
];

/** Share panel for a private duel: the invite link, copy and share. */
function DuelInvite({ code }: { code: string }) {
  const link = `${location.origin}/?duel=${code}`;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); window.setTimeout(() => setCopied(false), 2000); }
    catch { (document.getElementById("duel-link") as HTMLInputElement | null)?.select(); }
  };
  const canShare = typeof navigator.share === "function";
  return (
    <div className="a-card mt-6 w-full max-w-lg p-5">
      <div className="a-display text-xl">Send this link to your friend</div>
      <p className="a-muted">The bout starts as soon as they open it and accept. Code <b className="a-mono">{code}</b></p>
      <div className="mt-3 flex gap-2 flex-wrap">
        <input id="duel-link" className="a-input !text-base !w-auto flex-1 min-w-0" readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" />
        <button type="button" className="a-btn a-btn-sm" onClick={copy}>{copied ? "Copied" : "Copy link"}</button>
        {canShare && (
          <button type="button" className="a-btn a-btn-sm" onClick={() => navigator.share({ title: "KeyKO duel", text: "I challenge you to a typing fight!", url: link }).catch(() => {})}>
            Share
          </button>
        )}
      </div>
    </div>
  );
}

export function Searching({ scene, duel, status, cpuAt, arenaName, onCancel, onSkip }: {
  scene: PortraitScene;
  /** Private duel code while waiting for an invited friend; none = ranked search. */
  duel?: string;
  status: string;
  /** performance.now() time a CPU steps in, once queued for a real player. */
  cpuAt: number | null;
  arenaName: string;
  onCancel: () => void;
  onSkip: () => void;
}) {
  // One whole-second clock drives the timer, the CPU countdown and the tips.
  const [t0] = useState(() => performance.now());
  const [firstTip] = useState(() => Math.floor(Math.random() * TIPS.length));
  const [elapsed, setElapsed] = useState(0);
  const tip = (firstTip + Math.floor(elapsed / 4)) % TIPS.length;
  const cpuIn = cpuAt == null ? null : Math.max(0, Math.round((cpuAt - t0) / 1000) - elapsed);

  useEffect(() => {
    const tick = window.setInterval(() => setElapsed(Math.floor((performance.now() - t0) / 1000)), 250);
    return () => window.clearInterval(tick);
  }, [t0]);

  useEffect(() => {
    const fit = () => { scene.keepClear(innerWidth >= 1024 ? { top: 0.05, right: 0, bottom: 0.04, left: 0.42 } : { top: 0.05, right: 0, bottom: 0.52, left: 0 }); };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [scene]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="relative min-h-dvh flex a-enter bg-black">
      <div className="absolute inset-0"><ArenaCanvas scene={scene} fill label="Your fighter warming up" /></div>
      <div className="absolute inset-0 pointer-events-none bg-gradient-to-t from-black via-black/40 to-transparent lg:bg-gradient-to-r lg:from-black/90 lg:via-black/50 lg:via-45%" />
      <div className="absolute top-4 right-4 z-20"><SoundMixer /></div>
      <div className="relative z-10 w-full max-w-[1360px] mx-auto px-5 md:px-8 py-8 flex flex-col justify-end lg:justify-center items-start">
        <p className="a-title a-num text-7xl md:text-8xl" aria-hidden>{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}</p>
        <h1 className="a-title text-4xl md:text-5xl mt-3">{duel ? "Waiting for your friend" : "Finding an opponent"}</h1>
        <p className="text-lg text-[#c9cbd1] mt-2 min-h-[1.6em]" aria-live="polite">{status}</p>
        {duel && <DuelInvite code={duel} />}
        {!duel && cpuIn != null && (
          <div className="mt-4 w-full max-w-md">
            <div className="a-progress" aria-hidden>
              <div className="a-fill" style={{ "--fill-ms": `${SEARCH_MS}ms` } as CSSProperties} />
            </div>
            <p className="mt-3 text-[#c9cbd1]">If no real player shows up in <b className="a-num text-white">{cpuIn}s</b>, a CPU from the {arenaName} steps in.</p>
          </div>
        )}
        <div className="mt-6 flex flex-wrap gap-3">
          {!duel && cpuIn != null && <button type="button" className="a-btn" onClick={onSkip}>Fight a CPU now</button>}
          <button type="button" className="a-btn a-btn-ghost" onClick={onCancel}>Cancel</button>
        </div>
        <p key={tip} className="mt-8 a-enter max-w-md text-[#c9cbd1]"><b className="text-white">Coach:</b> {TIPS[tip]}</p>
      </div>
    </div>
  );
}
