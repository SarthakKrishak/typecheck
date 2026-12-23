import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import ArenaApp from './arena/ArenaApp.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { startAnalytics } from './lib/analytics.ts'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <ArenaApp />
    </ErrorBoundary>
  </StrictMode>,
);
// After first paint: analytics never delays the game.
window.setTimeout(startAnalytics, 0);
