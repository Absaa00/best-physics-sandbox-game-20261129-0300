# TumbleYard — Physics Sandbox

[![Built for make.fun](https://img.shields.io/badge/built%20for-make.fun-ff6b35)](https://make.fun)

A complete 2D physics sandbox game that runs in a desktop browser from
static files, with no network request. Built for the [make.fun](https://make.fun)
competition
[best-physics-sandbox-game-20261129-0300](https://make.fun/bounty/best-physics-sandbox-game-20261129-0300).

## Play

Open `game/index.html` in desktop Chrome (or serve `game/` with any static
server). Keyboard and mouse:

- **Build & spawn toolbar** — pick a part (crate, ball, plank, wheel, balloon,
  bomb) and click the yard to place it. Wheels dropped onto a crate pin
  themselves to it, so you can bolt wheels onto a chassis.
- **Presets** — Tower, Rover, Bridge, Dominoes, Wrecker, Pyramid, one click.
- **Drag & throw** — grab any part with the mouse and fling it.
- **Drive** — A / D (or arrow keys) drives every motorised wheel.
- **Rotate** — R rotates the part you are about to place; the Rotate tool
  turns a part already in the yard.
- **Gravity slider, pause (Space), clear (C), sound toggle.**

## Physics

TumbleYard ships its own 2D rigid-body engine (`game/physics.js`, written
for this game): circles and boxes, gravity, stacking, SAT box-box
collisions, sequential impulses with friction and restitution, pin / weld /
rope joints with motors, and breakable links — overload a bridge and its
welds snap, the deck collapses, and the rover goes down with it. Balloons
float and pop at the ceiling; bombs run a 1.2 s fuse and then throw
everything nearby.

## Layout

- `main.ts` — entry program (Node 22): copies `game/` and `screenshots/`
  to the output directory and writes `dossier.json` with `buildDossier`
  from `vendor/makefun-game.ts`.
- `game/` — the playable game: `index.html`, `style.css`, `physics.js`
  (the engine), `game.js` (game logic, presets, rendering).
- `screenshots/` — real renders of the game's own code, taken with headless
  Chromium driving the game itself.
- `tools/shots.mjs` — the screenshot driver (Playwright + headless Chromium).

## Reproduce

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

Run it twice: both runs write the same bytes.

## License

MIT — see [LICENSE](LICENSE).
