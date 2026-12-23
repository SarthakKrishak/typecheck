import { memo, useEffect, useRef, useState } from "react";
import type { Scene } from "../render/scene";

/**
 * Hosts a scene: fetches the 3D stage on demand, keeps the picture the size of
 * its box and stops drawing while it is off-screen. The bout itself keeps
 * running (timing, sounds) before the stage has loaded or if WebGL is missing.
 */
export const ArenaCanvas = memo(function ArenaCanvas({ scene, className = "", label, fill = false, still, hold = false }: {
  scene: Scene; className?: string; label: string;
  /** Fill the parent instead of keeping the scene's own proportions. */
  fill?: boolean;
  /** Picture shown until the first live frame. */
  still?: string;
  /** Show only the still for now; nothing is downloaded. */
  hold?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "live" | "failed">("loading");

  useEffect(() => {
    const box = host.current;
    if (!box || hold) return;
    let raf = 0, last = performance.now(), visible = true, gone = false;
    type Live = Awaited<ReturnType<typeof import("../stage/stage")["openStage"]>>;
    let live: Live = null;
    const float = (text: string, x: number, y: number, cls: string) => {
      const el = document.createElement("span");
      el.className = `s-float ${cls}`; el.textContent = text;
      el.style.left = `${x * 100}%`; el.style.top = `${y * 100}%`;
      el.addEventListener("animationend", () => el.remove());
      layer.current?.append(el);
    };
    const loop = () => {
      cancelAnimationFrame(raf);
      if (!visible || gone) return;
      raf = requestAnimationFrame((now) => {
        const dt = now - last;
        // 60 to 72 pictures a second are plenty: the rest of the time belongs to typing.
        if (dt < (live?.interval() ?? 12.4)) { loop(); return; }
        last = now;
        scene.update(dt);
        live?.frame(Math.min(dt, 50) / 1000);
        loop();
      });
    };
    loop();
    setState("loading");
    import("../stage/stage").then((m) => m.openStage(box, scene, float, () => gone)).then((v) => {
      if (!v) return;
      if (gone) { v.close(); return; }
      live = v; setState("live");
    }).catch((e) => { console.warn("3D stage unavailable", e); if (!gone) setState("failed"); });
    const ro = new ResizeObserver(() => live?.resize());
    ro.observe(box);
    const io = new IntersectionObserver(([e]) => { visible = !!e?.isIntersecting; if (visible) { last = performance.now(); loop(); } });
    io.observe(box);
    return () => { gone = true; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); live?.close(); };
  }, [scene, hold]);

  const photo = still ?? (state !== "failed" ? undefined : !scene.sport || scene.sport === "boxing" ? "/stills/hero.webp" : `/stills/${scene.sport}.webp`);
  return (
    <div role="img" aria-label={label} className={`s-stage ${fill ? "s-fill" : ""} ${className}`} style={fill ? undefined : { aspectRatio: `${scene.width} / ${scene.height}` }}>
      {photo && state !== "live" && <img src={photo} alt="" className="s-still" />}
      <div ref={host} className={`s-host ${state === "live" ? "is-live" : ""}`} />
      <div className="s-grade" aria-hidden />
      <div ref={layer} className="s-layer" aria-hidden />
      {state === "failed" && !still && <p className="absolute left-1/2 -translate-x-1/2 top-24 w-max max-w-[90%] px-4 py-2 text-center text-base rounded-[4px] bg-black/80 text-[#d5d7dc]">3D isn't available on this device or browser, so you see a photo. Everything else works as usual.</p>}
      {state === "loading" && !still && <div className="s-loading" aria-hidden />}
    </div>
  );
});
