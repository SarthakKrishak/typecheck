import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { defineConfig } from 'vite'

// https://vite.dev/config/
// A machine-wide NODE_ENV=development would otherwise make `vite build` ship
// React's development bundles (2x bigger, much slower). Builds are always production.
export default defineConfig(({ command }) => {
  if (command === "build") process.env.NODE_ENV = "production";
  return {
  define: command === "build" ? { "process.env.NODE_ENV": JSON.stringify("production") } : {},
  // Found up front, so the dev server doesn't stop to bundle them mid-fight.
  optimizeDeps: { include: ["three", "three/examples/jsm/objects/GroundedSkybox.js"] },
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["favicon.ico", "favicon.svg", "favicon.png", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png"],
      manifest: {
        name: "KeyKO - Type to Fight",
        short_name: "KeyKO",
        description: "Type to fight: a realistic 3D typing game. Every word is a strike.",
        theme_color: "#0a0b0d",
        background_color: "#0a0b0d",
        display: "standalone",
        start_url: "/",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          // Full-bleed background with the mark inside the 80% safe zone (Android crops it).
          { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          { src: "/favicon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
        ],
      },
      workbox: {
        // HTML is NOT precached: a precached index.html can outlive a deploy and
        // point at JS the new service worker just deleted (blank page). Pages go
        // network-first (cached copy only when offline); hashed assets precache.
        globPatterns: ["**/*.{js,css,svg}"],
        navigateFallback: null,
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          { urlPattern: ({ request }) => request.mode === "navigate", handler: "NetworkFirst", options: { cacheName: "pages", networkTimeoutSeconds: 4, expiration: { maxEntries: 8 } } },
          // Fighters and venues (versioned with ?v=): kept after their first use, so bouts start fast and work offline.
          { urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/(fighters|venues)\//.test(url.pathname), handler: "CacheFirst", options: { cacheName: "stage-v1", cacheableResponse: { statuses: [200] }, expiration: { maxEntries: 80 } } },
          { urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/stills/"), handler: "StaleWhileRevalidate", options: { cacheName: "stills" } },
        ],
      },
    }),
  ],
  build: {
    chunkSizeWarningLimit: 850,
  },
  };
})
