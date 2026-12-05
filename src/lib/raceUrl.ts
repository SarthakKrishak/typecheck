/**
 * Where the race / arena relay lives (server/race-server.mjs).
 * Kept dependency-free so the arena doesn't pull PeerJS into its bundle.
 */
export function getRaceWsUrl(): string | null {
  try {
    const env = import.meta.env as Record<string, string | undefined>;
    const configured = (env.VITE_RACE_WS_URL || "").trim();
    if (configured) return configured.replace(/\/+$/, "");
    // Zero-config local dev: a relay on the same host :8787.
    const { hostname, protocol } = window.location;
    if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]") {
      return `${protocol === "https:" ? "wss" : "ws"}://${hostname}:8787`;
    }
    return null; // production without VITE_RACE_WS_URL → no relay
  } catch {
    return null;
  }
}

/** HTTP base of the same relay (for the leaderboard API). */
export function getRaceHttpUrl(): string | null {
  const ws = getRaceWsUrl();
  if (!ws) return null;
  return ws.replace(/^ws(s?):\/\//, "http$1://").replace(/\/ws$/, "");
}
