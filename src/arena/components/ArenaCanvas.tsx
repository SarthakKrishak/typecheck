import { memo, useEffect, useRef } from "react";
import type { Scene } from "../render/scene";

/**
 * Hosts a canvas Scene: fits it to the container width, keeps it crisp on
 * HiDPI screens and pauses the loop while the canvas is off-screen.
 */
export const ArenaCanvas = memo(function ArenaCanvas({ scene, className, label, maxDpr = 2 }: { scene: Scene; className?: string; label: string; maxDpr?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let raf = 0;
    let last = performance.now();
    let visible = true;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round((rect.width * scene.height / scene.width) * dpr));
      // Assigning width/height clears the canvas and reallocates; only do it on real changes.
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting;
      if (visible) { last = performance.now(); loop(); }
    });
    io.observe(canvas);

    const loop = () => {
      cancelAnimationFrame(raf);
      if (!visible) return;
      raf = requestAnimationFrame((now) => {
        const dt = now - last;
        last = now;
        scene.update(dt);
        const k = canvas.width / scene.width;
        ctx.setTransform(k, 0, 0, k, 0, 0);
        scene.draw(ctx);
        loop();
      });
    };
    loop();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
    };
  }, [scene, maxDpr]);

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={label}
      className={className}
      style={{ width: "100%", aspectRatio: `${scene.width} / ${scene.height}`, display: "block" }}
    />
  );
});
