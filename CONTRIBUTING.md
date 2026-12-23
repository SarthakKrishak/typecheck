# Contributing to KeyKO

## Setup

```bash
git clone https://github.com/SarthakKrishak/typecheck.git
cd typecheck
npm install
npm run dev        # the game
npm run dev:race   # in a second terminal: the relay, for online play
```

## Before opening a PR

```bash
npm run lint
npm test           # needs Node 22.18+
npm run build      # includes the type-check
```

## Ground rules

- **Old clients keep working.** The app is installable, so cached versions stay in use after a deploy. Add to the relay protocol; don't change existing messages.
- **The relay decides ranked results.** Never trust a result, trophy count or damage total from the client.
- **One set of damage rules.** `src/arena/game/rules.ts` and the relay must agree; `npm test` checks that they do.
- **Keep it fast.** Don't set React state on every frame: the canvas draws itself, and React updates only when something on screen changes.
- **No third-party requests, cookies or personal data.** Anything new that leaves the device goes in [SECURITY.md](SECURITY.md).
- **Accessible.** Visible focus states, labels on controls, and respect for reduced motion.

## Questions

Open an [issue](https://github.com/SarthakKrishak/typecheck/issues).
