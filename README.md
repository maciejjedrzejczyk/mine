# MINE — a minimalist block world

**[▶ Play online](https://maciejjedrzejczyk.github.io/mine/)**

A Minecraft-like voxel game that runs in the browser. **No build step, no
dependencies, no assets**: open `index.html` and play.

*This game was created entirely by **qfn-3.8-next-4bit**.*

## Quick start

```
open index.html            # double-click it, or
python3 -m http.server 8000  →  http://localhost:8000
```

Everything is generated at runtime: the terrain, the 16px texture atlas, the
meshes, the sky, the light field, the animals, the sound.

![game](docs/shot.png)

## Controls

| Input | Action |
|---|---|
| `W A S D` | move |
| `Space` | jump / swim / rise (double-tap toggles flight — creative only) |
| `Shift` | sneak (on foot) / sink (flying, swimming, down a ladder) |
| `Ctrl` | sprint (see the note below) |
| double-tap `W` | sprint — the safe way |
| `F` | toggle flight (creative) |
| `V` | creative ⇄ survival |
| **Left click** | hold to break a block (cracks grow over its hardness); tap an animal to hit it |
| **Right click** | place block |
| **Middle click** | pick the targeted block |
| `1`–`9` | pick a slot on the visible page (the bar is 9 slots wide) |
| `0` / `-` | turn the block palette forward / back |
| wheel | walk the whole palette, across pages |
| `Q` | the last block you used |
| `Ctrl+Z` / `Ctrl+Shift+Z` | undo / redo |
| `T` | skip 6 hours |
| `N` | minimap |
| `B` | mark where you are standing (a waypoint you can name and walk back to) |
| `G` | feed the animal under the crosshair |
| `C` | shear a sheep |
| `L` | lead an animal, or tie it to a fence |
| `J` | name the animal under the crosshair |
| `H` | eat what is in hand |
| `M` | mute / unmute |
| `Shift+R` | re-roll the seed — asks first, and says how many edits it will drop |
| `F3` / `F1` / `F2` | debug panel / hide the HUD / save a screenshot |
| `Esc` | release the mouse / menu |

**Almost every one of those can be rebound** — the pause menu's **Keys** panel
re-keys any action, one key or chord per action (`NF-17`). Two things stay where
they are: `Esc`, because it is the key that has to work while the menu is open,
and the digits `1`–`9`, which always address the visible page of the bar
(`js/game.js:1725` — "1-9 frozen whatever the map says").

The bar is nine slots wide and the palette is longer than that: 36 blocks over
four pages by default (`DEFAULT_PALETTE`, up to 81 in a saved world), and the
palette is stored per world, so a cave world can carry stone and a garden world
wool.

Every gameplay key needs the mouse locked: with the pause menu open (or while
you are typing a world name) `W A S D`, `F`, `T`, `V`, `Shift+R`, `M` and the
hotbar digits do nothing. Opening the menu also lets go of whatever you were
holding — no walking into the panel, no digging behind it — and the world holds
perfectly still while you read it, so the block under your crosshair is the same
one you left.

Sprinting is held by default: it lasts while `W` is down. Double-tap `W` (two
presses within 300 ms) to start it, let go of `W` to stop. `Ctrl` works too,
but `Ctrl+W` is the browser's *close tab* and the browser gets there before the
page can, so double-tap is the route that never bites. The **Sprint** setting can
switch the sprint key to a latch instead (`sprintMode: "toggle"`) — for hands that
cannot hold two keys at once.

Flight is a creative power. `F` toggles it, and so does a double-tap of `Space`
(two presses within 320 ms) — in survival both answer *flight is a creative
power* instead, and switching to survival ends flight that was already going.
While flying, `Space` rises and `Shift` sinks you back to the ground; a second
double-tap ends flight and gravity takes over. Holding a key is one press, not a
series of taps: the browser repeats `keydown` every ~30 ms while a key is down,
and those repeats do not count.

## Two ways to play

**Creative** builds from nothing: every block on the palette, unlimited counts,
flight.
**Survival** is what you break you carry — the block comes out of the world and
into your pack, and every action has a cost. `V` switches, and the mode is stored
with the world.

### Hearts, appetite, and dying

* **20 health = 10 hearts** (`MC.HEALTH`). Falling costs 2 health per block past
  the first 3 (`FALL_FREE` 3, `HP_PER_BLOCK` 2); drowning costs 2 every second
  under water, standing inside a solid block 1 per second, and nothing can be hit
  twice inside 0.5 s (`INVULN`). The HUD shows hearts, an air bar while swimming,
  and an appetite bar.
* **Appetite is 20 points** (`MC.HUNGER`) and drains by activity, not by time:
  0.02/s walking, 0.11/s sprinting, 0.06 per jump, 0.06 per block dug, 0.004/s
  standing still. At zero it starts costing 1 health every 4 s down to 1 — it
  never starves you past that. Above 18 it regenerates 1 health every 4 s, and
  that costs 0.5 appetite. `H` eats what is in hand (wheat is 5 points) with a
  1.2 s cooldown.
* **Dying** puts up a death screen while the world keeps ticking behind it. You
  come back at world spawn, or at the nearest mark if you press the button on the
  screen; the pack comes back with you.

### What you break, and where it goes

A break with room in the pack goes straight into it. A break with no room falls
to the ground at the cell it came out of: it bobs and spins, merges with an
identical drop within 0.5 blocks, comes toward you inside 1.5, is picked up in
0.5 s of being that close, and expires after 300 s. At most 48 items lie on the
ground at once (`MC.ENTITY_ITEM_CAP`), each costing one draw call. Water floats
them to the surface; a block placed into one lifts it out instead of burying it.

**Undo** (`Ctrl+Z`) is a real stack of 256 steps (`MC.UNDO_LIMIT`): edits within
1.5 s of each other merge into one step, and undoing a break takes back the item
it paid out — including one that was still lying on the ground. **Redo**
(`Ctrl+Shift+Z`) pays it out again. Reach is 1 block beyond the break radius.

### Pack, crafting, furnace, chests

* **The pack is 36 slots of 64** (`MC.INV_CAP`, `MC.STACK`). There is no pack
  screen yet — the bar at the bottom is the world's palette, nine blocks to a
  page, and in survival each cell carries the count the pack holds. A depleted
  cell is marked and refuses to place (`js/game.js:1546`).
* **Crafting** is a 2×2 shapeless grid in the pause menu, and it only offers what
  your pack can actually pay for. Ten recipes: planks ×4 from oak or spruce,
  chest (4 planks), furnace (8 cobblestone), brick (4 cobblestone), wall ×6
  (3 cobblestone), stairs ×4 (3 planks), fence ×2 (2 planks), carpet ×3
  (2 wool), torch ×4 (a plank and a lump of coal).
* **The furnace** smelts sand → glass, cobblestone → stone, stone → brick, burns
  wood, planks, ladders or coal (`MC.FUEL`, 1–12 s each), and keeps running while
  you are on the other side of the world. Spill it or break it and the contents
  come with it.
* **A chest** is a pack that lives in the world instead of on you — the same 36
  slots of 64 as yours, up to 64 chests per world (`MC.CHEST_CAP`). Breaking one
  with no room in your pack is refused rather than lossy: the transfer is tried on
  a copy first, so it either happens whole or not at all.
* **Farming**: till soil into Farmland, plant wheat, and it walks through four
  stages. Growth is gated on the light the plant is standing in — below 0.12 it
  does not grow at all, so an indoor bed wants a lamp — with the season as a
  multiplier (1.00 spring and summer, 0.75 autumn, 0 winter) and rain worth 1.2×
  (`MC.cropGrowth`, `MC.ECOLOGY`).

## Animals

Sheep, cows, pigs, chickens and rabbits live on the land; fish and squid live in
the water. They are not decoration: each one is a body with a state machine
(`idle`, `wander`, `graze`, `flee`, `panic`, `leash`, `follow`, `swim`, and `drop`
for an item) that scores its options on every decision, with a 0.3 hysteresis
margin so nothing flickers (`MC.ENTITY_HYSTERESIS`), walks around walls with the
A\* in `js/path.js`, and arrives with the chunk it stands on.

* **Where they live** is a table, not a scatter: biome × season × time of day
  gives a weight per animal family (`MC.ECOLOGY`, `MC.spawnWeight`). A herd that
  cannot live somewhere is let go rather than re-rolled every minute.
* **How many** follows the quality preset — 8 / 16 / 32 / 32 (`MC.ENTITY_CAPS`),
  and the preset is a setting. Animals beyond 96 blocks despawn.
* **`G` feeds** the animal you are looking at, with food it actually wants — wheat
  for sheep, cows and chickens, carrots for pigs and rabbits; two fed animals
  breed, and the offspring is a 0.6-scale baby that grows up in a day
  (`MC.ENTITY_FEED_SECONDS` 45 s between feedings, `ENTITY_BREED_SECONDS` 120,
  `ENTITY_GROW_DAYS` 1). Wheat is the only food the world grows today, so in
  practice the wheat eaters are the ones that breed.
* **`C` shears** a sheep for 1–3 wool (`MC.ENTITY_SHEAR_MIN`/`_MAX`); the wool
  grows back on the calendar.
* **`L`** ties a lead to an animal or to a fence, 6 blocks of rope
  (`MC.ENTITY_LEASH_LEN`), and the animal walks the rope with you.
* **`J`** names one, and the name rides in the save.
* **A left click** hits one for 2 health (`ATTACK_DAMAGE` in `js/game.js:1190`) —
  four hits for a sheep, seven for a cow. A hurt animal panics for 3 s
  (`MC.ENTITY_PANIC_SECONDS`) and runs.

## Worlds (slots)

Up to **5 named worlds** live in the same browser. The pause menu has a world
picker with **New world** and **Delete**; the world you last played is reopened on
the next visit. Saves go to **IndexedDB**, with a transparent `localStorage`
fallback where IndexedDB is missing or blocked — and a slot call that has not
answered in 2.5 s falls back too, so a parked database can never hang the menu.
A browser that only ever had the old single-world save is adopted into
`World 1` on first boot. If all five seats are already taken, the old save is left
alone and the menu says so — the game opens an existing world rather than writing
the old one over it.

* Re-rolling the seed — `Shift+R`, or **Re-roll seed** under the world name —
  replaces the terrain of the world you are in and asks you to confirm first; it
  does not create a slot, and the world keeps its name and its birthday.
* The **Seed** box next to **New world** decides what the next world looks like.
  Type digits and that is the seed; type any other text and it is hashed to one,
  so `hello` builds the same world every time you type it. Leave it empty and the
  game rolls one. Two worlds typed with the same seed are the same terrain:
  `test/smoke.js:110-133` checks that generation is deterministic and
  order-independent, and `test/gen-parity.html` compares 3 seeds × 16 chunks byte
  for byte between the worker and the main thread.
* **Export** writes the world to a `.json` file (seed, edits, animals, chests,
  marks, settings — up to 5 MB, `MC.EXPORT_MAX`); **Import** reads it back into a
  slot, on a browser where the save itself is unreachable.
* `?slot=Name` opens a named world, `?slots=local` forces the `localStorage`
  backend, `?seed=` opens a throwaway world that is never written back.

### What a world knows about itself

Under the picker the menu states the world's own facts: **name** (editable — type
it and press Enter or hit **Rename**), **seed**, **when it was created**, **when
it last saved**, **how large the record is** and how many blocks you have changed.
The picker row for each world carries the same facts, so you can tell the worlds
apart without opening one. Renaming re-keys the saved world, so the name
follows you to the next visit; a re-rolled seed keeps the name and the birthday,
because it is the same world with different terrain. Names are up to 24
characters and must be unique — a name already taken is refused rather than
silently renaming something else. An unsaved world can be renamed too, and the
menu says so instead of pretending it was stored. The edit list is a row of
`[x, y, z, block]` tuples, so each changed block adds about 15 bytes — more the
farther out of the world it sits.

Bedrock cannot be broken. Progress is written a moment after each edit and
whenever you leave the page — only the **seed + the list of your edits** is
stored, plus the animals, chests, marks and clock, so a save is a few hundred
bytes. (A few browsers disable `localStorage` for `file://` pages; serving the
folder over HTTP re-enables saving.)

## What's in the box

* **World** — per-chunk streaming over an infinite x/z plane (render distance
  3–12 chunks, default 8), with a per-frame time budget so a burst of new chunks
  cannot stall a frame. Value-noise fBm relief, a per-seed sea level, beaches,
  lakes, dirt/stone strata, caves, bedrock. Four biomes — plains, desert, taiga,
  mountain — with alpine, rocky and mount-floor surface variants, chosen by a
  moisture/temperature field; they pick the surface block, the tree species
  (spruce with needle leaves, cactus, snow-covered dirt) and the animals.
  Generation runs in a Web Worker (`js/gen-core.js` + `js/gen-worker.js`) with a
  synchronous fallback, and `?nogen=sync` forces the fallback for comparison.
* **Blocks** — 46 of them, including the partial shapes from `js/shapes.js`:
  slabs, stairs, fences, walls, carpet, ladders, torches, and wheat in four
  stages. Fences and walls connect to their neighbours, a slab is a half block
  you can step onto, a ladder is what you climb, and a torch is a light source.
* **Light** — a real field, not a heightmap (`js/light.js`). Sky light comes down
  and spreads sideways, so a cave mouth is bright and a deep tunnel is not;
  torches (12) and glow lamps (14) push block light outward, and an edit relights
  the columns around it. The mesher writes the raw 0–15 sky and block levels per
  vertex; the shader floors them at 4 levels (`MINLIGHT`, `js/mesher.js:30`) so an
  unlit cell still reads as a shape instead of a hole in the world.
* **Water** — a fluid with levels 0–7 (`js/flow.js`, `MC.FLOW.MAX_LEVEL`). A
  source spreads as a bounded BFS, runs downhill, and settles level; a flowing
  sheet pushes whatever is floating in it along. Water surfaces are emitted twice
  — once facing up, once facing down — so a diver looking up sees the underside of
  the surface instead of the sky.
* **Falling sand and gravel** — knock the ground out from under a column and the
  blocks above it schedule themselves, fall as swept bodies and land
  (`js/fall.js`). A collapse joins the break that caused it in the undo stack, so
  one `Ctrl+Z` rewinds both, and a body whose chunk unloads mid-fall puts its
  block back rather than falling into the void.
* **Weather and calendar** — a day is 7 minutes by default and the year is four
  seasons of 8 days, both settings. Weather walks a world through clear, cloudy,
  rain, snow, storm and clearing (`MC.WEATHER`); rain and snow are particles,
  thunder is a sound, and the sky, the fog colour and the light level follow.
  Seasons change the temperature (`MC.SEASON_SHIFT`), what grows, what spawns, and
  whether the ground holds snow. The moon has phases. `T` skips 6 hours.
* **Renderer** — plain WebGL 1. One shader for terrain (texture atlas, per-face
  shading, per-vertex ambient occlusion, sky and block light, distance fog
  measured to `fogFar` and ~99% there, height-based valley haze, warm dawn/dusk
  fog colour), one for the selection wireframe, the break-progress cracking
  overlay, break and step particles, weather, and the sky rig — sun, moon and a
  260-star field drawn in eye space on their own projection, so they follow the
  player and outlive the fog's far plane — and separate opaque → water → glass
  passes. Animals and item drops are skinned boxes on their own program.
* **Meshing** — per-chunk quads with face culling and 4-level AO, uploaded once
  and re-meshed only when a block changes (plus the touching neighbour).
* **Culling** — chunks outside the view frustum are skipped (Gribb-Hartmann
  planes from the view-projection matrix), and the far ring is unloaded behind
  the fog.
* **Minimap** — a 128×128 top-down view of the world around you (`N`), drawn from
  the same chunk data as the mesh, with your marks on it and a seam that says
  which chunk row is stale.
* **Audio** — fully procedural Web Audio, no sample files: footsteps tuned per
  material (stone rings, sand thuds), a crack on break, a low thud on place, a
  filtered-noise wind bed whose level follows the day cycle, and an ambience per
  biome (`MC.ambienceFor`). Thunder. Starts on the first click, `M` mutes, and it
  degrades to silence where Web Audio is missing. Submerge your head and one
  low-pass on the master bus closes to 700 Hz — the click of a footstep goes, the
  thud stays — and it opens again when you surface. `MC.audio.muffle`,
  `MC.audio.cutoffHz()` and `MC.audio.stats.muffle` report the state without
  needing ears.

## Layout

```
index.html          shell: canvas, HUD, menu, crafting, keys, marks, slots
css/style.css       HUD, menu, crosshair, underwater tint
js/util.js          mat4, frustum planes, hash/noise helpers, PRNG, fog + particles
js/blocks.js        block registry (solid / liquid / transparent / light) + hardness
js/textures.js      procedural 8×8 texture atlas (128 px of 16 px tiles) + the ten crack stages (tiles 21–30)
js/noise.js         value noise + fBm
js/gen-core.js      the terrain recipe, shared with the worker
js/gen-worker.js    chunk generation off the main thread
js/world.js         storage, chunk bookkeeping, saves, slots, marks, world metadata
js/keys.js          the rebinding table: actions, chords, conflicts, storage
js/clock.js         days, seasons, moon phases, the calendar the world runs on
js/weather.js       the weather state machine, precipitation, sky tint
js/ecology.js       the biome × season table: crops, spawn weights, soundscape
js/light.js         the sky and block light field, and what an edit relights
js/flow.js          water: levels, spreading, downhill, the current it pushes
js/shapes.js        partial blocks: slabs, stairs, fences, walls, carpet, ladders
js/mesher.js        chunk → vertex/index buffers with AO and light
js/models.js        the creature atlas, box templates, and the drop cube
js/renderer.js      WebGL setup, passes, sky, selection box, animals, drops
js/body.js          the swept AABB every moving thing shares
js/health.js        hearts, damage, fall damage, drowning, respawn
js/food.js          the appetite bar and what each food is worth
js/fall.js          sand and gravel as falling bodies
js/inventory.js     the 36-slot pack, stacks, and what a full pack refuses
js/craft.js         the 2×2 grid and the ten recipes
js/smelting.js      the furnace: fuel, contents, and running while you are away
js/path.js          walking an animal around a wall
js/entities.js      animals and item drops: bodies, states, herds, caps, saves
js/map.js           the minimap canvas and its staleness seam
js/audio.js         procedural sound: footsteps per material, wind, ambience, the underwater low-pass
js/undo.js          the undo/redo stack, and the items an edit paid out
js/player.js        physics + voxel raycast
js/game.js          boot, HUD, input, editing, day/night, save/load
test/               node + headless-browser checks (see below)
```

Scripts are classic `<script>` tags in dependency order and share one global
`MC` namespace, which is what lets the game run straight from `file://`.

## Tests

Everything in one command (starts its own server on `$PORT`, default 8000):

```
./test/run-all.sh            # node suites + browser harnesses; non-zero if any check fails
./test/run-all.sh smoke geom # only these
PORT=8010 ./test/run-all.sh  # different server port
```

The suites exit non-zero when a check fails and end with a `RESULT PASS|FAIL n`
line, so a green run means something. `tools/headless.sh <page?query> [shot.png]`
runs one browser harness in headless Chrome and applies the same contract —
silence (crash, 404, no report) is a failure, not a pass. A full run is 31
suites and harnesses.

```
node test/smoke.js      # world gen, meshing, raycast, physics invariants, slot storage
node test/geom.js       # triangle winding, UV orientation, water height, two-sided water
node test/biome.js      # biome registry, biome blocks, atlas tiles, biome terrain
node test/blocks.js     # the registry: hardness, light, solidity, drops
node test/light.js      # the light field: sky down, block out, relight on edit
node test/shapes.js     # slabs, stairs, fences, walls: shape, collision, connection
node test/lod.js        # the far-ring level switch
node test/body.js       # the shared swept body: step-up, axes, sub-steps
node test/flow.js       # water spreading, downhill, level pools, the current
node test/fall.js       # falling sand and gravel
node test/clock.js      # days, seasons, moon phases
node test/season.js     # what each season does to growth and spawn
node test/weather.js    # the weather state machine and precipitation
node test/ecology.js    # the table: crops, weights, soundscape
node test/map.js        # the minimap seam
node test/keys.js       # rebinding: chords, conflicts, storage
node test/path.js       # pathing around a wall
node test/entity.js     # animals and drops: states, herds, caps, save/load
node test/survival.js   # health, fall damage, drowning, appetite
```

Browser harnesses (open them directly, or run them through `tools/headless.sh`):

* `test/play.html` — the big one: break/place/walk/jump/fly/save, the hold-to-break
  timing (a click alone does nothing; stone takes 0.9 s of held aim at 30 fps and
  at 120 fps; retargeting resets), the double-tap rules for sprint and flight, the
  world-slot lifecycle (create → switch → delete → cap), the world metadata block,
  crafting, the furnace, chests, and item drops on the ground — including 600 of
  them at once, one draw call each, still above 45 fps
* `test/creatures.html` — the creature atlas, and that every animal in a lineup is
  actually drawn, lit by the clock, and tips over when it dies
* `test/slots.html` — the world-slot storage layer on a stand-in IndexedDB, then a
  database that stops answering: the timeout guard and the fallback must keep the
  game able to read and write worlds
* `test/stream.html` (`?nogen=sync` for the second column) — chunk streaming under
  a time budget
Three more pages exist for looking at things rather than gating them — `atlas`,
`crack` and `synthetic` — and are not part of the 31.

* `test/atlas.html` — the texture atlas, labelled
* `test/crack.html` — one stone block at 0 / 25 / 50 / 90 % of its hardness, so the
  ten crack stages can be compared side by side
  (`WS=1240,340 ./tools/headless.sh test/crack.html /tmp/crack.png`)
* `test/fog.html` — one wide frame at R = 8 from the highest column, rendered twice:
  with the fog and without
* `test/sky.html` — the sun, moon and stars with nothing else in the frame
* `test/water.html` — an eye 1.6 blocks under the surface of a real lake, looking up
* `test/cull.html` — that the frustum skip actually skips
* `test/perf.html` — frame and generation budget
* `test/gen-parity.html` — the worker and the synchronous path build the same chunks
* `test/views.html?seed=4242` — four fixed camera views of one world
* `test/synthetic.html` — a hand-built scene (brick, glass, water) for checking
  winding and transparency

URL flags on `index.html`: `?seed=`, `?time=0..1`, `?yaw=`, `?pitch=`,
`?tp=x,y,z` (teleport), `?nomenu` (skip the menu), `?new` (start unsaved),
`?slot=Name`, `?slots=local|idb` (force the save backend), `?r=` and `?density=`
and `?fov=` (override a setting), `?lod=0` (turn the far-ring level off),
`?bench=seconds` (run the frame benchmark).

`?seed=` and `?new` are throwaway worlds: with either one the game writes nothing
at all — no slot record, no legacy mirror, and the pointer to the slot this browser
had open is left where it was — and the HUD says `not saved`. Deleting a saved
world is the menu's job, never a URL flag's.

## Tuning

* World height: `H` in `js/world.js` (64). The world is infinite in x and z — there
  is no world-size knob any more; `CX`/`CZ` are only the chunk grid of a single
  generated chunk, and `MC.DIMS` publishes them for the tests.
* How much of the world is resident: the render-distance slider (3–12 chunks),
  and `worldBudgetMs` in `js/game.js:91` (8 ms of world work per frame — the
  stream is budgeted in time, not in chunks per frame, so a burst of new chunks
  cannot stall a frame).
* Terrain shape: the fBm octaves in `js/gen-core.js`.
* Day and year: **Day length** (minutes) and **Season** in the menu
  (`MC.DAY_MINUTES` 7, `MC.setSeasonDays` 8), **Freeze time**, and **Weather** to
  pin a state instead of letting it cycle.
* Breaking: `hardness` per block in `js/blocks.js` (seconds of held aim; stone
  0.9 s, leaves 0.2 s, bedrock `Infinity`), and `BREAK_COOLDOWN` in `js/game.js`
  (0.15 s between two breaks). Progress is timed in seconds, not frames, so the
  rate does not depend on the refresh rate. The crack overlay is a 1.004× cube
  skinned with the ten stage tiles in `js/textures.js`.
* Undo: `MC.UNDO_LIMIT` (256 steps), `MC.UNDO_MERGE_MS` (1500 ms — edits closer
  than that become one step), `MC.UNDO_REACH` (1 block).
* Animals: `MC.ENTITY_CAPS` (8/16/32/32 by quality preset), `MC.ENTITY_DESPAWN_DIST`
  (96), `MC.FAR_ENTITY_DIST` (64 — the distance past which they stop being ticked
  in detail), `MC.ENTITY_HYSTERESIS` (0.3), `MC.ENTITY_TURN` (1.3 rad/s),
  `MC.ENTITY_PANIC_SECONDS` (3), `MC.ENTITY_GRAZE_SECONDS` (30),
  `MC.ENTITY_FEED_SECONDS` (45), `MC.ENTITY_BREED_SECONDS` (120),
  `MC.ENTITY_BABY_SCALE` (0.6), `MC.ENTITY_GROW_DAYS` (1), `MC.ENTITY_LEASH_LEN` (6).
* Drops: `MC.ENTITY_ITEM_CAP` (48 on the ground), `MC.ENTITY_ITEM_TTL` (300 s),
  `MC.ENTITY_MERGE_DIST` (0.5), `MC.ENTITY_MAGNET_DIST` (1.5),
  `MC.ENTITY_PICK_DIST` (0.45), `MC.ENTITY_PICKUP_SECONDS` (0.5),
  `MC.ENTITY_ITEM_SPIN` (1.9 rad/s), `MC.ENTITY_ITEM_BOB` (0.035),
  `MC.ITEM_CUBE` (0.32 blocks across).
* Appetite and health: `MC.HUNGER` and `MC.HEALTH` in `js/food.js` / `js/health.js`.
* Particles: the **Particles** slider and `MC.PARTICLE_CAP` in `js/util.js`
  (default 200; 10 spawn per broken block, oldest dropped first).
* Cave/tunnel brightness: `MINLIGHT` in `js/mesher.js:30` (4 of the 15 light
  levels — the floor below which deep faces stop going black; the shader applies
  it and `MC.mesh.expand` mirrors it for the tests).
* Footstep cadence: stride length in `Player.prototype.footstep` in
  `js/player.js` (2.0 m walking, 2.6 m sprinting, 1.35 m sneaking).
* Audio mix and material tuning: `VOL` (levels) and `RECIPE`
  (`freq`/`q`/`decay`/`tone` per block) in `js/audio.js`.
* Settings — sliders and checkboxes in the pause menu, persisted in
  `mine.settings.v1`: quality (low/medium/high/ultra, which also sets the animal
  cap), MSAA, resolution scale (60–100%), dynamic budget, render distance (3–12
  chunks), fog density (0.5–3), FOV (0.8–1.6 rad), mouse sensitivity (0.2–3),
  invert Y, view bob (the eye rises and falls ~0.055 blocks per stride), volume
  (0–100%), particles (40–800, `MC.PARTICLE_CAP` 200), brightness (0.7–1.6) and
  gamma (0.6–1.6, `NF-40`), day length (5–40 min), freeze time, season lock and
  season length, weather (pin a state or let it cycle), crosshair style (dot /
  ring / cross) and contrast (0.2–1), interface size (0.8–1.6), sprint mode (hold
  or toggle), reduced motion (no camera bob, no slot pop, no toast slide), and the
  key map. Keys added after the first three are optional on disk: a file holding
  only `R`/`density`/`fov` still loads and the new settings keep the values the
  game shipped with.
* World slots: `MC.SLOT_MAX` (5) and `IDB_TIMEOUT` (2500 ms) in `js/world.js`;
  the fallback store is `mine.slots.v1`, the open-world pointer `mine.slot.v1`.
* World names: `MC.WORLD_NAME_MAX` (24 characters) in `js/world.js`; an unnamed
  world is called `World <seed>` (`defaultWorldName`), and a record written before
  these fields existed says `size unknown` / `saved unknown` in the picker rather
  than showing 0. Marks: `MC.WAYPOINT_MAX` (16) and
  `MC.WAYPOINT_NAME_MAX` (24). Export: `MC.EXPORT_MAX` (5 MB).

## Notes & limits

* The world streams infinitely; the unload boundary is hidden by distance fog.
  The fog profile is measured across `fogNear..fogFar` (not out to the projection's
  far plane) and reaches 1 − exp(−4.4) = 0.988 at `fogFar`, which `MC.fogFor`
  keeps at or inside the last ring that is meshed, so the edge of the world is the
  colour of the sky. Fog parameters adapt to render distance, time of day, weather
  and the underwater state; `MC.fogFactor` mirrors the shader for the tests.
* Light is a field with propagation, but it is not a radiosity solve: one value per
  cell, no colour, no shadows cast by the sun's angle, and partial blocks are
  nearly transparent to it.
* Water is one fluid. There is no lava, no flooding of non-fluid blocks, and the
  simulation is bounded per tick, so a drained ocean does not drain instantly.
* Nothing hunts you. The animals are the only creatures, and they are prey: they
  flee, they panic, they do not attack. Night is darker and colder, not dangerous.
* The food table in `js/food.js` is ahead of the world: bread, carrots, potatoes,
  apples and every meat have values written down, and nothing grows, cooks or
  hunts them — the only thing you can actually eat is wheat, and a dead animal
  leaves no meat behind (`foodKind` in `js/game.js:2681`). The same gap reaches
  husbandry: pigs and rabbits want carrots, `heldFood` would accept a `Carrot` or
  `Potato` block, and neither block exists — so today only the wheat eaters breed.
* Dying costs you nothing but the walk back — no item loss, and a bed is a block
  you can place, not a respawn point.
* No multiplayer, no infinite vertical caves past the world height, no asset
  pipeline: everything you see and hear is generated at runtime.
