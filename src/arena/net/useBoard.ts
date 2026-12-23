import { useEffect, useState, type RefObject } from "react";
import { applyRow, cachedBoard, fetchBoard, watchBoard, type Board, type Scope } from "./leaderboard";

const REFRESH_MS = 30_000; // only used while live updates aren't connected

/**
 * A leaderboard that stays current by itself. `changed` is the fighter whose
 * row was just updated. Updates pause while the tab is hidden or `target`
 * is off screen, so idle visitors don't hold a connection open.
 */
export function useBoard(scope: Scope, target: RefObject<Element | null>): { board: Board | null; live: boolean; changed: string } {
  const [state, setState] = useState<{ scope: Scope; board: Board | null; live: boolean; changed: string }>(
    () => ({ scope, board: cachedBoard(scope), live: false, changed: "" }),
  );

  useEffect(() => {
    let stop: (() => void) | null = null;
    let onScreen = false;

    const start = () => {
      const ac = new AbortController();
      let live = false;
      const load = (force: boolean) => void fetchBoard(scope, ac.signal, force).then(
        (board) => setState({ scope, board, live, changed: "" }),
        () => { /* stopped */ },
      );
      load(false);
      const unwatch = watchBoard(
        scope,
        (raw) => {
          const hit = applyRow(scope, raw);
          if (hit) setState({ scope, board: hit.board, live: true, changed: hit.pid });
        },
        (on) => {
          if (on === live) return;
          live = on;
          setState((s) => ({ ...s, live: on }));
          if (on) load(true); // catch up on anything that changed before we were listening
        },
      );
      const timer = window.setInterval(() => { if (!live) load(true); }, REFRESH_MS);
      return () => { ac.abort(); unwatch(); window.clearInterval(timer); };
    };
    const update = () => {
      const want = onScreen && document.visibilityState === "visible";
      if (want && !stop) stop = start();
      else if (!want && stop) { stop(); stop = null; }
    };
    const io = new IntersectionObserver((entries) => { onScreen = entries.at(-1)!.isIntersecting; update(); }, { rootMargin: "200px" });
    if (target.current) io.observe(target.current);
    document.addEventListener("visibilitychange", update);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", update);
      stop?.();
    };
  }, [scope, target]);

  return state.scope === scope ? state : { board: cachedBoard(scope), live: false, changed: "" };
}
