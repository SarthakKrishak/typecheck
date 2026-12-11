# Security Policy

KeyKO is a browser app (static files on Vercel) plus one small **relay server**
(`server/race-server.mjs`) for online play. Solo typing tests and practice bouts
run entirely in your browser; your typed text never leaves your device.

## What talks to the network

| Feature | Where it goes | What is sent |
|---|---|---|
| Races, 1v1 bouts, tag team | The KeyKO relay (WebSocket, `VITE_RACE_WS_URL`) | Nickname, ink colour, fighter style, catchphrase, a random device id, live progress / damage counters. Rooms live in memory only. |
| Arena leaderboard | The relay (`GET/POST /lb`) | Public id (a hash of the device id), name, colour, style. Ranked results are recorded by the relay's referee, not uploaded by the app. |
| Usage analytics | Vercel Web Analytics (`/_vercel/insights`, same origin) and the relay (`POST /v`) | Page views and route, referring site, device type; country only if the relay sits behind Cloudflare. No cookies, no IP addresses stored, nothing that identifies you. Skipped when Do Not Track / Global Privacy Control is on. |
| Peer-to-peer races (fallback) | PeerJS signalling (`0.peerjs.com` by default), then direct WebRTC | Same as races. |
| "Your code" typing | `raw.githubusercontent.com` | Only the GitHub file URL you paste. |
| Fonts | Google Fonts | Standard font requests. |

### How the relay protects players

- Malformed requests are rejected (`400`), never crash the process.
- Per-IP connection and request limits; proxy headers are only trusted behind a
  known proxy (`TRUST_PROXY`, auto-detected on Render / Fly / Railway).
- The relay is the referee: it chooses fight words, caps damage to what a
  250 WPM typist could deal in the time elapsed, runs ranked CPU opponents,
  decides results and records leaderboard trophies. Race progress, finish
  times and WPM are checked against the clock (300 WPM ceiling).
- Private race rooms: passcodes are compared in constant time, wrong guesses
  are rate-limited per IP and room, and passcodes are never saved in the browser.
- Optional `ALLOWED_ORIGINS` restricts which sites may open WebSockets.
- Analytics are aggregate daily counters. Unique counts use a salted hash that
  rotates every UTC day; raw IPs and user agents are never written to disk.
  The `/stats` API and `/admin` dashboard require `STATS_TOKEN`.

## Browser storage

| Key | Contents |
|---|---|
| `typing-settings-v9` | Theme, caret, sound, mode preferences |
| `typing-history-v2` | Test results (max 200) |
| `typecraft_deck_v1` | Vocabulary deck words |
| `typecraft_race_rooms_v1` | Recent race rooms (max 24; passcodes are not stored) |
| `typecraft_daily_v1` | Daily challenge streak |
| `typecraft_card_name` | Name on the Wrapped card |
| `typecheck-arena` | Fighter profile, local career, device id |
| `keyko_seen_v1` | "Has visited before" flag for new-vs-returning counts |

Clearing browser data removes everything permanently.

## Reporting

For sensitive issues use [GitHub's private vulnerability reporting](https://github.com/SarthakKrishak/Typecraft/security/advisories/new). Do **not** open a public issue.

We aim to respond within 48 hours.
