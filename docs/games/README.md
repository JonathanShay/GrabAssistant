# Games

Small browser games, served at **games.grabass.app** (`games.grabass.app/<folder>/`). Each is a folder of static
files: no build step.

| Path | What | Address |
|---|---|---|
| `index.html` | The landing page: every game, each with its top scorer (from `/api/scores`). grabass.app's start screen links here ("Play our free games", `web/index.html`) | https://games.grabass.app/ |
| `idolpeak/` | Idol Peak: an original arcade platformer (ladders, rolling boulders, six stages, two bosses) | https://games.grabass.app/idolpeak/ |
| `twistwire/` | Twistwire: a 3D twisty-cube circuit puzzle (12 levels, a daily puzzle, random puzzles, a guided demo). Its high score is the campaign score: each level's best (up to 1,000 for moves, 500 for speed, halved by a hint), added up; its "stage" is the number of levels solved | https://games.grabass.app/twistwire/ |
| `mothstorm/` | Mothstorm: an original arcade shooter (moth swarms that fly in, form up and dive; a Matriarch can snare your ship, and shooting her as she dives wins it back as a twin; every fourth stage a glow round). Endless stages; its "stage" is the stage reached | https://games.grabass.app/mothstorm/ |
| `starthread/` | Starthread: an original one-button climb (hold to throw a thread of light to a star, swing, let go to fly, before a rising void catches you). Drawn with WebGL 2 (a shader nebula, bloom, shockwaves); its music is generated and adds layers as the multiplier grows. Endless sectors, one every 300 m; its "stage" is the sector reached | https://games.grabass.app/starthread/ |

- **Adding a game:** a folder of its own; a card for it in `index.html` (copy Idol Peak's `<li class="game">`, with
  `data-game` set to its id, and a 3:4 `cover.jpg`); in the game, an **All games** link back to `../` (copy Idol Peak's `.allgames`); and its id in `GAMES` in `site/src/scores.js` (deploy the
  Worker), or the landing page can't show its top score and the game can't save one. If its stage isn't a stage, say
  how it reads with `data-stage-text` on the card (Twistwire's: `solved {n} of 12 levels`).

- **Publishing:** copy `games/` to the public repo's `docs/games/` and push ([wiki/releasing.md](../wiki/releasing.md),
  "Publishing the sites"). The site Worker serves that folder at games.grabass.app.
- **High scores:** the site Worker's `/api/scores` (`site/src/scores.js`), with initials, one entry per browser. How
  it's checked and how to remove an entry: [wiki/cloudflare.md](../wiki/cloudflare.md#games-gamesgrabassapp).
  Opened as a file, or wherever that API doesn't answer, a game keeps its scores on the device instead.
- **Everything is made in the page:** the pictures are drawn on a canvas and the music and sounds are generated with
  Web Audio. Nothing is loaded from other sites.
- **Fonts:** `idolpeak/fonts/` holds Lilita One and Nunito (Latin), `twistwire/fonts/` and `mothstorm/fonts/` Chakra Petch and DM Sans,
  and `starthread/fonts/` Unbounded and Outfit (Latin), all from Google Fonts, under the SIL Open Font License 1.1, which allows bundling them.
- **Trying one locally:** open its `index.html` directly (scores stay on the device), or run the site Worker with
  `npx wrangler@3 dev` in `site/` to try the API (after `migrations-0008-game-scores.sql` with `--local`).
- **Mothstorm's cover:** drawn by the game itself. Open `mothstorm/index.html?cover` over HTTP (`python3 -m http.server`
  in `games/`) in a 720×960 window and screenshot it as `cover.jpg`. `?debug` exposes the game's state as `window.MS`
  for headless play-tests.
- **Starthread's cover:** drawn by the game itself, the same way: `starthread/?cover` over HTTP in a 360×480 window at
  2× (720×960), screenshot after about 6 seconds. `window.__starthread` exposes `start`, `press`, `unpress` and the
  world for headless play-tests. It needs WebGL 2 and says so where it's missing.
