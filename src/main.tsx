import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
// The arena is the home page: bundle it with the entry (no request waterfall).
import ArenaApp from './arena/ArenaApp.tsx'

// Routes:
//   /          → Typecheck Arena (stickman typing fights)
//   /classic   → the original typing test (lazy)
//   /overlay   → streamer overlay for the classic test (lazy)
const path = window.location.pathname.replace(/\/$/, "");
const isOverlay = path.endsWith("/overlay");
const isClassic = path.endsWith("/classic");

const ClassicApp = lazy(() => import('./App.tsx'));
const OverlayView = lazy(() => import('./components/Overlay.tsx').then((m) => ({ default: m.OverlayView })));

if (isClassic || isOverlay) {
  // The classic UI's fonts load only where they're used, without blocking paint.
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = 'https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&family=JetBrains+Mono:wght@400;500&family=Lexend:wght@400;500&family=Atkinson+Hyperlegible:wght@400;700&display=swap';
  document.head.appendChild(l);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <Suspense fallback={null}>
        {isOverlay ? <OverlayView /> : isClassic ? <ClassicApp /> : <ArenaApp />}
      </Suspense>
    </ErrorBoundary>
  </StrictMode>,
)
