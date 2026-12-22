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
| `ringlight/` | Ringlight: an original survival game (ten minutes of night; cross your own trail of light to close a ring, and what's inside burns). A new power to pick at each level (weapons, passives, four combinations), four wisps to unlock with starlight, three bosses, and a Daily Night with a set wisp and rule. WebGL 2 and generated music, as Starthread. Its "stage" is the minute reached, 1 to 10, or 11 for a run that reached dawn | https://games.grabass.app/ringlight/ |
| `driftline/` | Driftline: an original anti-gravity racer (seeded tracks in four looks, six rivals who draft and bump, drift to charge a boost, top three to stay in the circuit, a garage between races, five craft to unlock, a Daily Track with your ghost). WebGL 2 and generated synthwave. Its "stage" is the race reached | https://games.grabass.app/driftline/ |
| `murmur/` | Murmur: an original flight game (lead a murmuration of thousands of starlings, simulated on the GPU, over five dusk regions; falcons, hawks, harriers and owls, turbines, power lines and storms; a Calm or Wild road at each fork, a trait at each roost, three more species to unlock with feathers, a Daily Flight). WebGL 2 and generated music that swells with the flock. Its "stage" is the region reached, up to 50 | https://games.grabass.app/murmur/ |
| `stormkeep/` | Stormkeep: an original turn-based tactics roguelite (three lighthouse keepers hold nine hex islands; every creature shows its next move, and you push, pull and swap them into the sea, the lightning and each other; three beasts, twelve rewards, three more keepers to unlock with lamplight, a Daily Storm). WebGL 2 at night in the rain, and generated music. Its "stage" is the island a run ended on, or 10 when all nine were held | https://games.grabass.app/stormkeep/ |
| `sundown/` | Sundown Rail: an original Western train robbery in 3D (ride beside a steam train in the desert, trade fire with guards on the roofs, at the doors and in the cab, jump from the saddle, fight car to car, set the brake or cut the express car loose and blow the safe; jobs by day, dusk and night, a hideout to spend the take, bounty riders, four outlaws to unlock, a Daily Job). WebGL 2 with shadows and a generated Western score. Its "stage" is the job reached | https://games.grabass.app/sundown/ |
| `cloudlinks/` | Cloudlinks: original physics golf on floating islands above the clouds (nine seeded holes each run with gaps, bounce pads, moving platforms and rails; four clubs, spin and wind; a perk after each hole; a par-or-better streak; four over par ends the run; four balls to unlock with feathers; a Daily Course). WebGL 2 at golden hour and generated lounge jazz. Its "stage" is the hole reached, or 10 when the course is finished | https://games.grabass.app/cloudlinks/ |

- **Adding a game:** a folder of its own; a card for it in `index.html` (copy Idol Peak's `<li class="game">`, with
  `data-game` set to its id, and a 3:4 `cover.jpg`); in the game, an **All games** link back to `../` (copy Idol Peak's `.allgames`); and its id in `GAMES` in `site/src/scores.js` (deploy the
  Worker), or the landing page can't show its top score and the game can't save one. If its stage isn't a stage, say
  how it reads with `data-stage-text` on the card (Twistwire's: `solved {n} of 12 levels`), and give a last stage
  its own words with `data-final-stage` and `data-final-text` (Ringlight's 11: `reached dawn`). Each page links the
  shared `favicon.svg` and `favicon.ico` at the top of `games/` (`../favicon.svg` from a game).

- **Publishing:** copy `games/` to the public repo's `docs/games/` and push ([wiki/releasing.md](../wiki/releasing.md),
  "Publishing the sites"). The site Worker serves that folder at games.grabass.app.
- **High scores:** the site Worker's `/api/scores` (`site/src/scores.js`), with initials, one entry per browser. How
  it's checked and how to remove an entry: [wiki/cloudflare.md](../wiki/cloudflare.md#games-gamesgrabassapp).
  Opened as a file, or wherever that API doesn't answer, a game keeps its scores on the device instead.
- **Idol Peak's effects:** the game draws on a 2D canvas; where WebGL2 is available, a second canvas on top shows
  that picture through shaders (the `FX` module: bloom, sun shafts and lens flare, heat haze, waterfall shimmer, swamp
  reflections, shockwaves, light in the dark stages, and a color grade per stage, set in `LOOK`). **G** or the
  sparkle button turns them off (remembered as `idolpeak.fx`); without WebGL2 the 2D canvas shows as before. If the
  game runs below about 25 fps with them on, it drops the shafts and flare by itself.
- **Everything is made in the page:** the pictures are drawn on a canvas and the music and sounds are generated with
  Web Audio. Nothing is loaded from other sites.
- **Fonts:** `idolpeak/fonts/` holds Lilita One and Nunito (Latin), `twistwire/fonts/` and `mothstorm/fonts/` Chakra Petch and DM Sans,
  `starthread/fonts/` Unbounded and Outfit, and `ringlight/fonts/` Bricolage Grotesque and Manrope , `driftline/fonts/` Big Shoulders Display and Saira , `murmur/fonts/` Cormorant and Albert Sans , `stormkeep/fonts/` Fraunces and Hanken Grotesk , `sundown/fonts/` Rye and Barlow Semi Condensed , `cloudlinks/fonts/` Instrument Serif and Figtree (Latin), all from Google Fonts, under the SIL Open Font License 1.1, which allows bundling them.
- **Trying one locally:** open its `index.html` directly (scores stay on the device), or run the site Worker with
  `npx wrangler@3 dev` in `site/` to try the API (after `migrations-0008-game-scores.sql` with `--local`).
- **Mothstorm's cover:** drawn by the game itself. Open `mothstorm/index.html?cover` over HTTP (`python3 -m http.server`
  in `games/`) in a 720×960 window and screenshot it as `cover.jpg`. `?debug` exposes the game's state as `window.MS`
  for headless play-tests.
- **Starthread's cover:** drawn by the game itself, the same way: `starthread/?cover` over HTTP in a 360×480 window at
  2× (720×960), screenshot after about 6 seconds. `window.__starthread` exposes `start`, `press`, `unpress` and the
  world for headless play-tests. It needs WebGL 2 and says so where it's missing.
- **Ringlight's cover:** a frame of real play. Over HTTP in a 360×480 window at 2× (720×960), call
  `window.__ringlight.start()`, set `R.p.inv` high and `setBot(true)` (the built-in pilot that closes rings), hide all
  but the canvas, lay the title's `.logo` over the top at 80px, and screenshot about 90 ms after `R.rings` goes up.
  `?cover` shows the logo alone over the title screen.
- **Driftline's cover:** a frame of real play: `driftline/?shot` in a 360×480 window at 2× (720×960), the autoplay bot driving race 3 (`window.__driftline`: `start`, `setBot`, `skipTo`), with the logo over a dark gradient. `?cover` fixes the title screen's background race to seed 77.
- **Murmur's cover:** `murmur/?cover` over HTTP in a 360×480 window at 2× (720×960), screenshot after about 10 seconds (a fixed seed, a low camera on the flock, the logo over the fields). `window.__murmur` exposes `start`, `setBot`, `goBiome`, `spawnPred` and the run for headless play-tests.
- **Stormkeep's cover:** `stormkeep/?cover` over HTTP in a 360×480 window at 2× (720×960): a seeded island in play with the logo over it and a lightning bolt every 2.5 seconds. `window.__stormkeep` exposes `start`, `setBot`, `jump`, `lose` and the run for headless play-tests.
- **Sundown Rail's cover:** `sundown/?cover` over HTTP in a 360×480 window at 2× (720×960): the rider beside the express car with guards on the roof, logo only. `window.__sundown` exposes `start`, `bot`, `god`, `advance` and `state` for headless play-tests. The page was built by joining parts in a scratchpad; `index.html` is now the source.
- **Cloudlinks's cover:** `cloudlinks/?cover` over HTTP in a 360×480 window at 2× (720×960) plays a fixed course (seed 20261222, hole 3) from a camera beside the green; screenshot while the ball is coming down (`__cloudlinks.B.z` at least 121). `window.__cloudlinks` exposes `start`, `setBot`, `skipIntro`, `aim`, `swing` and `pickPerk`. The page was built by joining parts in a scratchpad; `index.html` is now the source.
