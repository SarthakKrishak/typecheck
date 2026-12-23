# KeyKO

<p align="center">
  <strong>Your keyboard is your fist.</strong><br/>
  A free, open-source typing game: realistic 3D athletes fight with every word you type.
</p>

<p align="center">
  <a href="https://keyko.imaginum.in"><strong>Play at keyko.imaginum.in</strong></a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License"/></a>
  <a href="https://github.com/SarthakKrishak/typecheck/pulls"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg" alt="PRs Welcome"/></a>
</p>

## How it plays

- Type the highlighted word and press <kbd>Space</kbd> to land a hit. Longer words and clean streaks hit harder.
- A typo makes you stumble and costs you health.
- Knock your rival out, or be ahead when the 99-second round ends.

## Features

- **Ranked 1v1** against real players near your trophy count. If nobody turns up within 30 seconds, a CPU steps in, always labelled as one.
- **Duel a friend** or play **2v2 tag team** by invite link; CPUs can fill empty tag team slots.
- **Quick fight** against a CPU, straight from the home page.
- **Four sports**: boxing, kung fu, fencing and archery, with motion-captured moves in photographed venues. Same damage rules in each.
- **Ring walks**: both fighters are introduced and face off before every online bout.
- **Live leaderboard** for your arena and for all arenas: ranks change on screen as bouts finish, and the server referees every result.
- Works on phones, installs as an app, and has no accounts, ads or cookies.

## Run it locally

```bash
git clone https://github.com/SarthakKrishak/typecheck.git
cd typecheck
npm install
npm run dev        # the game, http://localhost:5173
npm run dev:race   # in a second terminal: the relay, for online play
```

| Command | What it does |
|---|---|
| `npm run dev` | Dev server |
| `npm run dev:race` | Relay server on port 8787 |
| `npm run build` | Type-check and production build |
| `npm run lint` / `npm run typecheck` | Static checks |
| `npm test` | Plays real matches against a temporary relay (about 20 s; Node 22.18+) |

## Project structure

```
src/arena/
├── ArenaApp.tsx   # which screen is showing
├── screens/       # Home, Lobby, Searching, Versus, Fight, TagTeam
├── game/          # fight engine and damage rules
├── net/           # matchmaking, tag team rooms, leaderboard
├── render/        # what happens in a bout (timing, hits), independent of drawing
├── stage/         # the 3D stage: athletes, movement, venues, cameras (three.js, loaded on demand)
└── store/         # fighter, career and sound settings (localStorage)
server/
├── race-server.mjs  # the relay: matchmaking, referee, tag team, leaderboard
├── leaderboard-db.mjs  # saves the leaderboard to Supabase
├── supabase.mjs     # Supabase project URL and public key, shared with the client
├── words.mjs        # fight words, shared with the client
├── stats.mjs        # aggregate usage counters
└── admin/           # usage dashboard
supabase/migrations/ # leaderboard table, permissions and live updates
```

Built with React 19, TypeScript, Vite, Tailwind CSS 4, Zustand, Canvas 2D, Web Audio, `ws` and Supabase.

## Deploying

The front end is a static build (`dist/`, hosted on Vercel). The relay is one Node process: `node server/race-server.mjs`. Every setting is described in [.env.example](.env.example). For production:

- Set `VITE_RACE_WS_URL` when building the front end.
- Set `ALLOWED_ORIGINS` on the relay, so other websites can't open connections to it.
- Set `SUPABASE_SECRET_KEY` on the relay, so ranked results reach the leaderboard. For your own Supabase project, run `supabase/migrations` there and change `server/supabase.mjs`.
- Put `LEADERBOARD_FILE` and `STATS_FILE` on a disk that survives restarts.
- Set `STATS_TOKEN` to turn on the usage dashboard at `/admin`.

Vercel Web Analytics is optional: enable it under *Project → Analytics*.

## Privacy

Your fighter and career are kept in your browser. Online play sends your fighter card and damage totals to the relay. The words you type are not sent. [SECURITY.md](SECURITY.md) lists everything that leaves your device.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © [Sarthak Krishak](https://github.com/SarthakKrishak). Bundled fonts have their own licences: [public/fonts/LICENSES.txt](public/fonts/LICENSES.txt).
