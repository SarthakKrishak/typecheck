import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { startAnalytics } from './lib/analytics.ts'
// The arena is the home page: bundle it with the entry (no request waterfall).
import ArenaApp from './arena/ArenaApp.tsx'

// Routes:
//   /          → KeyKO arena (stickman typing fights)
//   /classic   → the original typing test (lazy)
//   /overlay   → streamer overlay for the classic test (lazy)
const path = window.location.pathname.replace(/\/$/, "");
const isOverlay = path.endsWith("/overlay");
const isClassic = path.endsWith("/classic");

const ClassicApp = lazy(() => import('./App.tsx'));
const OverlayView = lazy(() => import('./components/Overlay.tsx').then((m) => ({ default: m.OverlayView })));

// A tab left open across a deploy can try to load a chunk that no longer
// exists. Reload once to pick up the new build instead of breaking.
window.addEventListener('vite:preloadError', (e) => {
  try {
    if (sessionStorage.getItem('tc-chunk-reload')) return;
    sessionStorage.setItem('tc-chunk-reload', '1');
  } catch { /* storage blocked: still reload once */ }
  e.preventDefault();
  window.location.reload();
});
window.addEventListener('load', () => { try { sessionStorage.removeItem('tc-chunk-reload'); } catch { /* ignore */ } });

if (isClassic || isOverlay) {
  // The classic UI's fonts load only where they're used, without blocking paint.
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = 'https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&family=JetBrains+Mono:wght@400;500&family=Lexend:wght@400;500&family=Atkinson+Hyperlegible:wght@400;700&display=swap';
  document.head.appendChild(l);
}

/**
 * The arena's look depends on its hand-drawn fonts. Rendering before they
 * arrive means text first lays out in a fallback font and then jumps when
 * the real one swaps in (layout shift on every reload). Wait for them,
 * capped so a slow network never blocks the page for long. The service
 * worker caches the font files, so repeat visits are instant.
 */
function arenaFontsReady(): Promise<unknown> {
  if (isClassic || isOverlay || !('fonts' in document)) return Promise.resolve();
  const load = Promise.all(
    ['1em "Permanent Marker"', '1em "Patrick Hand"', '1em "Courier Prime"'].map((f) => document.fonts.load(f)),
  );
  return Promise.race([load, new Promise((r) => setTimeout(r, 1200))]).catch(() => undefined);
}

void arenaFontsReady().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <Suspense fallback={null}>
          {isOverlay ? <OverlayView /> : isClassic ? <ClassicApp /> : <ArenaApp />}
        </Suspense>
      </ErrorBoundary>
    </StrictMode>,
  )
  // After first paint: analytics never delays the game.
  window.setTimeout(startAnalytics, 0);
});
