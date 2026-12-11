import {
  RACE_MAX_WORDS,
  RACE_PROTO_V,
  localStartsAt,
  sanitizeMode,
  sanitizeName,
  type NetPlayer,
  type RaceEvents,
  type RaceMode,
  type RaceSession,
  type RoomInfo,
} from "./raceNet";

/* ═══════════════════════════════════════════════════════════════════
   raceSocket — WebSocket transport for KeyKO races.
   Primary path: a tiny authoritative relay (server/race-server.mjs).
   One plain WebSocket per client, no NAT traversal, works for all users
   on any network. Falls back to PeerJS P2P when the relay is unreachable.
   Configure with VITE_RACE_WS_URL (wss://… in production).
   ═══════════════════════════════════════════════════════════════════ */

const WS_TIMEOUT_MS = 5000;
const HANDSHAKE_MS = 12000;
const DROP_AFTER_MS = 15000;
const HEARTBEAT_MS = 5000;
const MAX_WPM = 300;

export { getRaceWsUrl } from "./raceUrl";
import { getRaceWsUrl } from "./raceUrl";

type ServerMsg =
  | { t: "welcome"; youId: string; roster: NetPlayer[]; words: string[]; limit: number; isPrivate: boolean; mode: RaceMode; startsAt: number | null; startsIn?: number | null }
  | { t: "reject"; reason: string }
  | { t: "roster"; players: NetPlayer[] }
  | { t: "countdown"; startsAt: number; startsIn?: number }
  | { t: "allDone" }
  | { t: "hostLeft" }
  | { t: "hostMigrated"; newHostId: string }
  | { t: "pong"; now: number };

function validPlayer(p: unknown): p is NetPlayer {
  if (!p || typeof p !== "object") return false;
  const o = p as Record<string, unknown>;
  return (
    typeof o.id === "string" && o.id.length <= 64 &&
    typeof o.name === "string" &&
    typeof o.progress === "number" &&
    typeof o.wpm === "number" &&
    typeof o.finished === "boolean"
  );
}

function connectWs(url: string, timeoutMs = WS_TIMEOUT_MS): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      reject(e);
      return;
    }
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        try { ws.close(); } catch { /* noop */ }
        reject(new Error("ws-timeout"));
      }
    }, timeoutMs);
    ws.onopen = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        resolve(ws);
      }
    };
    ws.onerror = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        reject(new Error("ws-unreachable"));
      }
    };
  });
}

function makeSession(ws: WebSocket, youId: string, isHost: boolean): RaceSession {
  let lastPartial = 0;
  const session: RaceSession = {
    mode: "net",
    via: "ws",
    youId,
    isHost,
    sendProgress(p, wpm, finished) {
      if (ws.readyState !== WebSocket.OPEN) return;
      const now = Date.now();
      if (!finished && now - lastPartial < 200) return; // ~5×/sec partials; finish always sends
      lastPartial = now;
      try {
        ws.send(JSON.stringify({
          t: "progress",
          p: Math.max(0, Math.min(100, Math.round(p))),
          wpm: Math.max(0, Math.min(MAX_WPM, Math.round(wpm))),
          finished, // the relay stamps finish times with its own clock
        }));
      } catch { /* drop */ }
    },
    startRace() {
      try { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "start" })); } catch { /* drop */ }
    },
    leave() {
      try {
        (session as unknown as { __stopHb?: () => void }).__stopHb?.();
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "bye" }));
      } catch { /* noop */ }
      try { ws.close(); } catch { /* noop */ }
    },
  };
  return session;
}

/** Attach handlers, send the lobby hello, resolve on welcome. */
function handshake(
  ws: WebSocket,
  events: RaceEvents,
  session: RaceSession,
  hello: Record<string, unknown>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let welcomed = false;
    let dead = false;
    let lastSeen = Date.now();
    let hbTimer: number | null = null;

    const stopHb = () => {
      dead = true;
      if (hbTimer) window.clearInterval(hbTimer);
      hbTimer = null;
    };
    (session as unknown as { __stopHb: () => void }).__stopHb = stopHb;

    const timer = window.setTimeout(() => {
      stopHb();
      reject(new Error("join-timeout"));
    }, HANDSHAKE_MS);

    const send = (msg: unknown) => {
      try { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); } catch { /* drop */ }
    };

    ws.onmessage = (e) => {
      let m: ServerMsg;
      try {
        m = JSON.parse(String(e.data)) as ServerMsg;
      } catch {
        return;
      }
      if (!m || typeof m.t !== "string") return;
      if (!welcomed) {
        if (m.t === "welcome") {
          welcomed = true;
          window.clearTimeout(timer);
          session.youId = m.youId;
          lastSeen = Date.now();
          events.onMode?.("net");
          events.onWords(m.words.filter((w) => typeof w === "string").slice(0, RACE_MAX_WORDS));
          events.onRoomInfo({
            limit: [2, 4, 8, 16, 32].includes(m.limit) ? m.limit : 8,
            isPrivate: !!m.isPrivate,
            mode: sanitizeMode(m.mode),
          } satisfies RoomInfo);
          events.onRoster(m.roster.filter(validPlayer), m.youId);
          const at = localStartsAt(m.startsAt, m.startsIn);
          if (at != null) events.onCountdown(at);
          hbTimer = window.setInterval(() => {
            if (dead) return;
            if (Date.now() - lastSeen > DROP_AFTER_MS) {
              events.onDisconnected();
              session.leave();
              return;
            }
            send({ t: "ping", now: Date.now() });
          }, HEARTBEAT_MS);
          resolve();
        } else if (m.t === "reject") {
          window.clearTimeout(timer);
          stopHb();
          reject(new Error(typeof m.reason === "string" ? m.reason : "rejected"));
        }
        return;
      }
      lastSeen = Date.now();
      if (m.t === "roster") events.onRoster(m.players.filter(validPlayer), session.youId);
      else if (m.t === "countdown") {
        const at = localStartsAt(m.startsAt, m.startsIn);
        if (at != null) events.onCountdown(at);
      }
      else if (m.t === "hostLeft") events.onHostLeft();
      else if (m.t === "hostMigrated") events.onHostMigrated?.(m.newHostId);
      // allDone / pong need no UI action — standings are final via roster.
    };
    ws.onerror = () => {
      if (!welcomed) {
        window.clearTimeout(timer);
        stopHb();
        reject(new Error("ws-unreachable"));
      }
    };
    ws.onclose = () => {
      if (!welcomed) {
        window.clearTimeout(timer);
        stopHb();
        reject(new Error("ws-closed"));
      } else if (!dead) {
        // Stop the heartbeat too, or it fires onDisconnected() a second time.
        stopHb();
        events.onDisconnected();
      }
    };

    send(hello);
  });
}

export async function hostRoomSocket(opts: {
  url?: string;
  code: string;
  words: string[];
  limit: number;
  passcode?: string;
  mode: RaceMode;
  name: string;
  youId: string;
  events: RaceEvents;
}): Promise<RaceSession> {
  const url = opts.url ?? getRaceWsUrl();
  if (!url) throw new Error("ws-unconfigured");
  const ws = await connectWs(url);
  const session = makeSession(ws, opts.youId, true);
  try {
    await handshake(ws, opts.events, session, {
      t: "create",
      v: RACE_PROTO_V,
      code: opts.code.trim().toUpperCase(),
      name: sanitizeName(opts.name),
      clientId: opts.youId,
      words: opts.words.filter((w) => typeof w === "string").slice(0, RACE_MAX_WORDS),
      limit: [2, 4, 8, 16, 32].includes(opts.limit) ? opts.limit : 8,
      passcode: opts.passcode?.trim().slice(0, 64) || "",
      mode: sanitizeMode(opts.mode),
    });
  } catch (e) {
    try { ws.close(); } catch { /* noop */ }
    throw e;
  }
  return session;
}

export async function joinRoomSocket(opts: {
  url?: string;
  code: string;
  name: string;
  passcode?: string;
  youId: string;
  events: RaceEvents;
}): Promise<RaceSession> {
  const url = opts.url ?? getRaceWsUrl();
  if (!url) throw new Error("ws-unconfigured");
  const ws = await connectWs(url);
  const session = makeSession(ws, opts.youId, false);
  try {
    await handshake(ws, opts.events, session, {
      t: "join",
      v: RACE_PROTO_V,
      code: opts.code.trim().toUpperCase(),
      name: sanitizeName(opts.name),
      clientId: opts.youId,
      passcode: opts.passcode?.trim().slice(0, 64) ?? "",
    });
  } catch (e) {
    try { ws.close(); } catch { /* noop */ }
    throw e;
  }
  return session;
}
