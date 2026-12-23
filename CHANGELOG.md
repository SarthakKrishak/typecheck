# Changelog

All notable changes to KeyKO (formerly Typecheck) are documented here.

## [Unreleased]

### Added
- Realistic 3D fighters, motion-captured moves, photographed venues and a live crowd
  replace the hand-drawn look in all four sports.
- Ring walks: both fighters enter with a name card, then face off over the tale of
  the tape. The wait before an online bout is now 12.5 seconds (was 7.5).
- Live leaderboard on Supabase, for your arena and for all arenas. Trophies now
  survive relay restarts, and a Supabase outage only delays results.

### Removed
- The classic typing test and everything only it used: `/classic`, `/overlay`,
  race rooms, daily challenge, badges, coach, replays and themes. Old links
  redirect to the home page. Saved classic data in players' browsers is untouched.

### Changed
- Much faster: the home page opens on a photograph and starts the live bout only when
  you try it. Each device gets a drawing quality it can hold, fights adapt if they
  fall behind, and loading a bout no longer freezes the page.
- Home page buttons sit above the demo fight; "Quick fight vs CPU" starts a bout
  directly. Lobby fight buttons stay on screen while you scroll.
- A rematch against a CPU is against the same CPU, with no intro.
- No web fonts: text uses the device's own. Screens faster than 120 Hz
  no longer make the canvas draw extra frames.
- Phones are asked to tap to open the keyboard before the bell.
- Relay tests (`npm test`); `npm run typecheck` now checks the code (it checked no files).

### Fixed (arena)
- A bout is no longer lost track of when the rival quits during the intro.
- Cancelling a search while connecting no longer leaves you in the queue.
- Caps Lock and phone auto-capitals no longer count as typos, and several words
  arriving in one input event all count.
- Duels and tag team keep trying while the relay wakes up.
- "Start over" on the error screen clears the save that caused the error.
- The relay saves pending results on shutdown and keeps an unreadable
  leaderboard file instead of overwriting it.
- Canonical, social and sitemap URLs point at keyko.imaginum.in; an invented
  star rating was removed from the search metadata.

The entries below predate the removal, so some describe features that are now gone.

### Security
- Relay can no longer be crashed by a malformed request URL (HTTP or WebSocket upgrade).
- Proxy IP headers are trusted only behind a known proxy (`TRUST_PROXY`), so
  per-IP limits can't be bypassed with a spoofed `CF-Connecting-IP`.
- `ws` upgraded to 8.23.2 (GHSA-37g9-w4hg-h9qr).
- Arena referee: fight words are chosen by the server, damage is capped to what
  a 250 WPM typist could deal in the time elapsed, and nothing counts before the bell.
- Ranked CPU fallback bouts now run on the relay, and the leaderboard records
  results from the referee instead of trusting self-reported careers.
  Eviction protects established players.
- Races: progress before the countdown ends, impossible jumps and client-made
  finish times are rejected; finish times use the relay's clock.
- Private rooms: rate-limited passcode guesses, constant-time compare, and
  passcodes are no longer stored in localStorage (old ones are scrubbed).
- An arena socket can't switch into a race room; `"toString"` is no longer a CPU tier.

### Fixed
- Time races: the clock no longer stalls while you type; standings rank by WPM;
  long races no longer run out of words; countdowns use relative timing, so
  device clocks can't skew the start.
- Race typing: whole-word commits (IME / swipe) score correctly, the space only
  counts after a correct word, and paste is blocked.
- Rejoining a private room from "Recent rooms" asks for the passcode again.
- The relay connection no longer reports a disconnect twice.
- Online 1v1: a local time-up or K.O. fallback no longer forfeits a won bout;
  online opponents never share your ink colour.
- Classic test: no crash on a keystroke right after the final word; IME commits
  aren't dropped; per-second WPM / consistency / burst; the ghost replays your
  best run and honours a custom ghost WPM; Adaptive Lab keeps working past 200
  runs; the empty Vocabulary Deck shows its add box; the Wrapped card name
  accepts spaces; badges unlock right away; footer shows the real version.
- GitHub file URLs are rebuilt from their path (and must be https).

### Added
- Usage analytics: Vercel Web Analytics plus a cookie-free relay dashboard at
  `/admin` (set `STATS_TOKEN`) with live players and daily activity.

### Added (arena)
- **Archery**, a fourth sport. Archers face off across a turf range (straw-bale
  targets, yardage lines, wind flags, "KEYKO RANGE"), each with a recurve bow,
  a live string, a quiver and a headband feather. Moves: snap shot, power draw,
  high lob, kneeling brace, jump shot and a three-arrow volley special; a typo
  is a misfire that drops the arrow at your feet. Arrows actually fly the lane
  (released, then landing on the usual hit timing), with bowstring twang and
  arrow-thunk sounds. Same damage rules as every sport; archers drop where they
  stand on a K.O. so they never land on a tag partner.
- Two new fighters: **Ninja** (dark hood with an eye slit, long scarf tails,
  lean build, quick jabs and kicks) and **Heavyweight** (mohawk, stubble, a gut
  over the waistband, thick strokes, hook and uppercut heavy). Damage rules are
  unchanged, so every style stays equally fair.

## [1.1.0] — 2026-12-06

### Added
- Tag team 2v2: invite link (`?team=CODE`), Red/Blue corners, switch teams,
  pick who fights first, fill empty slots with server-run CPUs. Bout 1 is each
  team's top fighter, then the second pair tags in; partners wait at ringside
  and everyone watches the live bout. Most bouts wins; 1–1 goes to total damage.
- Name plates over every fighter (and tag partners) in the ring.

### Changed
- Renamed to **KeyKO** (formerly Typecheck Arena). Saved progress is kept.
- New brand mark (keycap + crossed swords) and a complete icon set: favicon.ico,
  SVG, PNG, Apple touch icon, PWA any + maskable icons, cache-busted links.
- New social preview image (og-image.jpg, 194 KB).
- Crowd signs are bigger, brighter, always held up and cheer fighters by name.

## [1.0.0] — 2026

### Added
- Typing test engine with 5 modes (time, words, quote, zen, custom)
- Real-time race with public/private rooms and passcodes
- Analytics dashboard with keyboard error heatmap and finger breakdown
- Weak-key coach with targeted drills and smart sentence generation
- Replay theater with keystroke-level scrubbing
- Daily challenge with seeded words and streak tracking
- FUT-style season card with PNG export
- Mechanical keyboard sounds (WebAudio, pre-warmed)
- Ghost pace (replay your best run keystroke-for-keystroke)
- Adaptive difficulty
- Vocabulary deck with 30% injection
- Health nudge (Pomodoro + stretch reminders)
- Hand guide (SVG finger hint)
- Rhythm metronome mode
- Streamer overlay route (/overlay)
- 6 themes (Graphite, Ink, Paper, Midnight, Forest, Rose)
- PWA with offline support
- Accessibility: dyslexia font, high contrast, focus mode, breathing bar
- Custom text mode with GitHub file fetch
- CSV export for history and race results
