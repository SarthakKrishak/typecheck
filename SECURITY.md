# Security Policy

KeyKO is a browser app (static files on Vercel) plus one small **relay server**
(`server/race-server.mjs`) for online play. Quick fights against a CPU run
entirely in your browser. The words you type are never sent.

## What talks to the network

| Feature | Where it goes | What is sent |
|---|---|---|
| Ranked bouts, duels, tag team | The KeyKO relay (WebSocket, `VITE_RACE_WS_URL`) | Nickname, ink colour, fighter style, catchphrase, a random device id, career totals, live damage and WPM. Rooms live in memory only. |
| Arena leaderboard | Supabase (read only, with live updates) and the relay (`GET/POST /lb`) | Public id (a hash of the device id), name, colour, style. Ranked results are recorded by the relay's referee, which saves them to Supabase; the app can't upload them. |
| Usage analytics | Vercel Web Analytics (`/_vercel/insights`, same origin) and the relay (`POST /v`) | Page views and route, referring site, device type; country only if the relay sits behind Cloudflare. No cookies, no IP addresses stored, nothing that identifies you. Skipped when Do Not Track / Global Privacy Control is on. |

Fonts and sounds come from the site itself. Supabase is contacted only while a
leaderboard is on screen.

### How the relay protects players

- Malformed requests are rejected (`400`), never crash the process.
- Per-IP connection and request limits; proxy headers are only trusted behind a
  known proxy (`TRUST_PROXY`, auto-detected on Render / Fly / Railway).
- The relay is the referee: it chooses fight words, caps damage to what a
  250 WPM typist could deal in the time elapsed, runs ranked CPU opponents,
  decides results and records leaderboard trophies.
- The leaderboard table is read-only to the public (row level security). Only the
  relay's `SUPABASE_SECRET_KEY` can write, and nobody else can post to the live
  update channels. The publishable key in `server/supabase.mjs` is public by design.
- Optional `ALLOWED_ORIGINS` restricts which sites may open WebSockets.
- Analytics are aggregate daily counters. Unique counts use a salted hash that
  rotates every UTC day; raw IPs and user agents are never written to disk.
  The `/stats` API and `/admin` dashboard require `STATS_TOKEN`.

## Browser storage

| Key | Contents |
|---|---|
| `typecheck-arena` | Fighter profile, career, recent bouts, sound settings, device id |
| `keyko_seen_v1` | "Has visited before" flag for new-vs-returning counts |

Browsers that used the retired classic typing test may still hold its old
`typing-*` and `typecraft_*` entries. KeyKO leaves them alone.

Clearing browser data removes everything permanently.

## Reporting

For sensitive issues use [GitHub's private vulnerability reporting](https://github.com/SarthakKrishak/typecheck/security/advisories/new). Do **not** open a public issue.

We aim to respond within 48 hours.
