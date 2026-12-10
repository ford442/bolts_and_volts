# Level Format Reference

Complete schema for level JSON files in `public/levels/` and the manifest that lists them.
Verified against the loaders as of this writing:

- `src/lib/levelSchema.ts` — the format itself, defined once with Valibot: the TS types are inferred from it, the normalizer and the validator walk it, and `public/levels/level.schema.json` is generated from it (`npm run gen:level-schema`)
- `src/lib/levelData.ts` — `normalizeLevelData`, `extractBackgroundLayerConfigs`, `extractDecorConfigs`
- `src/game/levelAssets.ts` — `loadBackgroundLayers`, `loadDecorLayers`
- `src/lib/levelManifest.ts` — `normalizeLevelManifest`
- `cpp/src/Game.cpp` — `Game::loadLevel` (copies the already-normalized fields into a `LevelSpec` for `Simulation::loadLevel`, `cpp/src/sim/`, without checking them again)

## How a level is loaded

1. The level loader (`src/game/levelLoader.ts`) fetches `/levels/manifest.json`, then `/levels/<file>` for the selected entry.
2. `normalizeLevelData` reads the JSON against the schema and splits it in two:
   - **Core level** (`name`, `description`, `spawn`, `bounds`, `killY`, `camera`, `platforms` (with `oneWay` / `patrol`), `goals`, `checkpoints`, `hazards`, `payload`, `terminals`, `launchers`) is passed to C++ via `Game::loadLevel`. Only these whitelisted keys reach WASM, as plain numbers (C++ never parses JSON).
   - **TS-only data** (`backgroundLayers`, `decor`, per-platform `visual`, `author`) stays in the renderer/UI layer. C++ never sees it.
3. Parsing is **lenient** (`parseLenient`): a malformed list entry is skipped and a malformed optional value is left out (so its default applies) rather than the level being rejected, so a broken level still boots. What reaches C++ is complete and finite.
4. `validateLevel` (`src/lib/levelValidator.ts`) walks the same JSON against the same schema (messages come from hints attached to it; cross-field checks such as a spawn below `killY` are its own rules) and reports everything the loader dropped or defaulted. Each message has the form
   `[level <id> (<file>)] platforms[3].size.y: expected finite number, found string "abc" — entry skipped`.
   Errors go to `console.error`, warnings to `console.warn`; a valid level logs nothing. In dev builds a banner also shows the counts and the first issue. It re-runs on every load, including `R` reload. Absent optional sections (`camera`, `decor`, `backgroundLayers`) are never reported.

## Editor support

Every shipped level starts with `"$schema": "./level.schema.json"`. Editors that read JSON Schema (VS Code does out of the box) then autocomplete field names and flag typos, wrong types and unknown keys while you type. The file is generated; never edit it by hand. After changing `src/lib/levelSchema.ts`, run `npm run gen:level-schema` (a unit test fails while it is stale). The `$schema` key is ignored by the game.

The game has its own editor too: open `?edit=<level id>` (or **Edit level** in the game) to place, drag and resize everything on the canvas, edit fields in an inspector with the validator's report beside it, playtest the draft in place and save or download the JSON, formatted like the shipped files. A level can also travel as a link, `#level=bvl1.<code>`, which is checked strictly on load (size and count limits, no schema errors, bundled images only). See the [level editor](./level-editor.md).

## Coordinate system

- World units, not pixels. The viewport is 10 world units wide (height follows aspect ratio).
- **+Y is up**, +X is right. There is no fixed origin; `(0, 0)` is just a convention. Existing levels put the spawn ground near `y = -3`.
- `position` for platforms, goals, hazards, the payload, terminals, launchers, doors, crates, plates, cats, collectibles, dialogue boxes and decor is the **center** of the rectangle; `size` is full width/height.
- Texture/`uv` rectangles are in **source-image pixels** of the shipped file (`public/platform.png` is 512×512; its 2048×2048 master is in `art/source/`).

## Top-level fields

| Field | Required | Type | Consumed by | Notes |
|---|---|---|---|---|
| `name` | no | string | C++ + UI | Defaults to `untitled-level` in C++; UI falls back to manifest `name`, then `id`. |
| `description` | no | string | C++ + UI | Falls back to manifest `description`. |
| `author` | no | string | UI only | Shown as "by …". Falls back to manifest `author`. |
| `spawn` | no* | `{x, y}` | C++ | *Without it the player keeps its default position — always set it. |
| `bounds` | no* | `{min:{x,y}, max:{x,y}}` | C++ | Clamps the **camera** (not the player). Both `min` and `max` are required for it to apply. Omit → camera unclamped. |
| `killY` | no | number | C++ | World y of the **kill plane**: a player whose whole body is below it respawns (at the spawn or the latest checkpoint). Default: 8 units below `bounds.min.y`; with no `bounds`, 8 units below the lowest platform (a moving platform's path included); with neither, no kill plane. Keep it below the spawn: the validator reports a spawn below it, and the sim ignores a plane its own respawn point is past. |
| `camera` | no | object | C++ | See below. |
| `platforms` | effectively yes | array | C++ + renderer | If missing/empty/all-invalid, a **built-in fallback platform set** is loaded instead. |
| `partner` | no | `{x, y}` | C++ + renderer | A second dog: Bolts starts at `spawn`, Volts here, and `C` swaps which one the keys drive. |
| `goals` | no | array | C++ | Touching one completes the level (while carrying the `payload`, if the level has one). |
| `checkpoints` | no | array | C++ | Entering one makes it the respawn point. |
| `hazards` | no | array | C++ + renderer | Touching one respawns the player. Optional patrol. |
| `payload` | no | object | C++ + renderer | One pickup. When present, goals only complete while it is carried. |
| `terminals` | no | array | C++ + renderer | Volts + `E` switches on its `target`: opens a door or disables a hazard, by id. |
| `doors` | no | array | C++ + renderer | Solid boxes with an `id`, open while a plate or terminal naming it is active. |
| `crates` | no | array | C++ + renderer | Heavy solid boxes that fall, hold plates down, and break under a ground pound. |
| `plates` | no | array | C++ + renderer | Pressure plates: pressed by Bolts or a crate, they switch on their `target`. |
| `cats` | no | array | C++ + renderer | Space cats: patrol, notice, pounce. Contact respawns; a pound stuns. |
| `collectibles` | no | array | C++ + renderer | Picked up on touch; counted in the mission results. |
| `dialogue` | no | array | C++ + UI | Boxes that show a line once, the first time the driven dog enters. |
| `launchers` | no | array | C++ + renderer | Entering one sets the player's velocity. |
| `backgroundLayers` | no | array | renderer | Parallax and/or world-space painted layers. Default: single `./background.webp` parallax layer. |
| `decor` | no | array | renderer | Default: none. |

### `platforms[]`

| Field | Required | Type | Notes |
|---|---|---|---|
| `position` | yes | `{x, y}` | Center. Entry is skipped if missing or non-finite. |
| `size` | yes | `{x, y}` | Width, height. |
| `visual` | no | boolean | `false` = collision only (no sprite drawn). Default `true`. |
| `oneWay` | no | boolean | `true` = only the top face is solid (see below). Default `false`, a solid box. |
| `patrol` | no | `{x0, y0, x1, y1, speed}` | Makes it a moving platform (see below). All five must be finite numbers or the platform is static. |
| `breakable` | no | boolean | `true` = a ground pound landing on it destroys it (see below). Default `false`. |
| `label` | no | string | Free-form author note; ignored by all loaders (`test-1.json` uses it). |

Invisible collision example: `{ "position": {"x": 8.0, "y": -2.9}, "size": {"x": 0.8, "y": 0.8}, "visual": false }`.
Visual flags are index-aligned with *valid* platforms (invalid entries are dropped before indexing, so skipped entries don't misalign them).

Platforms are resolved in index order (among the valid entries) when the player overlaps more than one, and that includes moving ones: a mover is tested every tick at its current position, in its index slot.

#### One-way platforms (`"oneWay": true`)

Only the **top face** is solid, and only for a player whose feet were at or above that top before the move and who is not rising (`velocity.y <= 0`). A jump from below passes up through it; if the jump does not clear the top, the player falls back down through it too. It has no sides (walking into one at body height does nothing) and no underside. Landed on, it is an ordinary floor: grounded, coyote time when walking off, `Landed` on the tick of contact. There is no drop-through. Drawn with the platform texture at 60% opacity.

#### Breakable platforms (`"breakable": true`)

A solid platform (it may be one-way or moving too) that **Bolts's ground pound** destroys when the pound lands on its top: the dog falls on through, the platform stops colliding and stops being drawn, and the sim emits `Broke` (debris particles and the `land` sound). Nothing else breaks it: a plain landing, a launch, a crate or Volts's hover leave it whole. It stays broken until the next level load (a respawn does not rebuild it). Its snapshot entry is the platform's index in the `BROKEN` block. Drawn with the platform texture, warmed and darkened.

#### Moving platforms (`patrol`)

`patrol: { x0, y0, x1, y1, speed }` moves the platform's centre back and forth between `(x0, y0)` and `(x1, y1)` at a constant `speed` in units/s, turning at each end. The path may be horizontal, vertical or diagonal. It starts at the point of the path nearest its `position` (so put `position` on the path). A negative `speed` uses its absolute value; `speed: 0` or a path with no length leaves it static. It can also be `oneWay`. It is solid like any platform and ignores other platforms (it follows its path through them, which is how a tram can slide into a dock).

- **Riding:** a player standing on it moves with it, in the same tick, so they are never inside it or a tick behind. A rider whose feet also rest on a static platform (a dock the mover slid into) is carried up and down but not dragged sideways. Jumping off keeps only the player's own velocity.
- **Walls and ceilings:** a rider carried into a static platform stops at its surface; the mover carries on. Nothing is crushed: a solid mover that ends a move still overlapping the player (it pushed them into a wall, or squeezed them against the floor) lets them through until they no longer overlap.
- **Pushing:** a solid mover that runs into a player who is not riding it pushes them out along its motion (rising: onto its top). A one-way mover only picks up a player whose feet were at or above its top.
- Fast movers are substepped by the same rule as long falls, so neither the rider nor the mover can skip across a thin platform.
- State lasts until the next level load: a respawn does not reset a mover's position. Drawn with the platform texture at its current position.

### `launchers[]`

| Field | Required | Type | Notes |
|---|---|---|---|
| `position` | yes | `{x, y}` | Center. |
| `size` | yes | `{x, y}` | Width, height. |
| `velocity` | yes | `{x, y}` | Units/s. A missing or non-finite `velocity` skips the entry. |
| `label` | no | string | Author note; ignored. |

A trigger, not a solid (overlap rule as hazards: touching edges do not count). The first tick the player overlaps it, the player's velocity is **replaced** by `velocity`, both axes, and the sim emits one `Launched` (with the launcher's index; it plays the `jump` sound). It re-arms once the player has left. Both characters. A launch leaves the ground like a jump, without the jump cut (letting go of a held jump key does not shorten it) and without coyote time.

The replacement is total: a launch during a ground pound swaps the pound's downward speed for `velocity` and does **not** end the pound (it stays active until it lands or times out); during a hover it keeps the hover's low gravity. Horizontal speed above the character's run speed is clamped as soon as a direction is held, so steer-heavy launches should be mostly vertical. A pad sitting on a floor fires instead of a landing.

Launchers are checked after collision (so a pad fires from a resolved position) and before hazards: a launcher and a hazard in the same box launch, then the hazard still respawns the player. A respawn onto a launcher does not fire it until the player has left and come back. For height: a launch of `vy` rises about `vy² / 49` units (so 19 u/s clears ~7.3), the same gravity as a jump minus its takeoff tick. Drawn as an amber quad.

### `goals[]`

Same shape as a platform without `visual`: `position` + `size`, both required. Goals do not need a platform under them. Duplicated goals each trigger independently.

### `checkpoints[]`

Same shape as a goal: `position` + `size`, both required, plus an optional `label`. A checkpoint is a trigger, not a solid, and has no art yet (use `decor` to mark one). The first tick the player's box **overlaps** it (touching edges do not count), its centre becomes the respawn point and the sim emits one `CheckpointReached` for it. It re-arms once the player has left, so standing in one, or being respawned onto one, does not repeat; entering the same one again later does. The **latest** one entered is the respawn point, whatever its index, and `loadLevel` always starts a level with none (respawn = `spawn`).

Respawn puts the player at the checkpoint's **centre**, at rest, so set `position.y` where the player's centre should stand (a resting player is half its height, 0.4, above the platform top), not on the floor. Everything else about a respawn is unchanged: the payload goes back to its pad (so a checkpoint past the pad means walking back for the package), hazards, terminals and goals keep their state.

Checkpoints are indexed by position among the **valid** entries, like hazards. The index is what the shell saves per level (see *Progress*), so reordering or removing checkpoints in a level makes an old saved index point at a different one, or at none (then the game starts that level from the spawn).

### `hazards[]`

| Field | Required | Type | Notes |
|---|---|---|---|
| `position` | yes | `{x, y}` | Center. Entry is skipped if missing or non-finite. |
| `size` | yes | `{x, y}` | Width, height. |
| `patrol` | no | `{x0, x1, speed}` | Moves along x between `x0` and `x1` at a constant `speed` (units/s), turning at each end. All three must be finite numbers or the hazard is static. `x0 > x1` is swapped, a negative `speed` uses its absolute value, `position.x` outside the range is clamped into it, and `speed: 0` is static. |
| `id` | no | string | What plates and terminals name in `target` to disable it. Ids are shared with doors and must be unique across both. |
| `label` | no | string | Author note; ignored. |

Hazards are triggers, not solid: an **overlap** (touching edges do not count) puts the player back at the respawn point (`spawn`, or the latest checkpoint) at rest, ends any active ability (ready again), and returns a carried payload to its pad. Hazards, terminals and goals keep their state through a respawn; only a level load (`R`, level switch) resets them. A hazard a terminal has disabled stops moving and uses its disabled sprite.

Hazards are indexed by position among the **valid** entries (like platform `visual` flags): an entry the loader skips does not take an index, and the validator says when that shifts a (deprecated) `disablesHazard` index. Name hazards by `id` instead.

### `payload`

| Field | Required | Type | Notes |
|---|---|---|---|
| `position` | yes | `{x, y}` | Center of the pad it starts on (and returns to). |
| `size` | yes | `{x, y}` | Width, height. |
| `label` | no | string | Author note; ignored. |

A single object, not an array. Overlap picks it up; it then rides centred on top of the player's collision box and collides with nothing. Dying or reloading puts it back at `position`. **With a payload, the level's goals only fire while it is carried** (once per goal, as usual). Without one, touching a goal completes the level as before, so `test-1`, `demo-decor` and `demo-pano` are unchanged. If either vector is invalid the payload is ignored, and the goals go back to plain touch.

### `terminals[]`

| Field | Required | Type | Notes |
|---|---|---|---|
| `position` | yes | `{x, y}` | Center. |
| `size` | yes | `{x, y}` | Width, height. |
| `target` | yes* | string | The `id` of the door it opens or the hazard it disables. An id no door or hazard has makes it do nothing (the validator says so). |
| `disablesHazard` | deprecated | integer ≥ 0 | The old index form, still loaded: index into the valid `hazards`, converted to that hazard's id (one is assigned if the hazard has none). Ignored when `target` is set. The validator warns either way. |
| `label` | no | string | Author note; ignored. |

*A terminal with neither does nothing.

Pressing the ability key (`E`) while **Volts** overlaps an unused terminal switches its target on for the rest of the level load and marks the terminal used (shown by its used sprite): a door opens for good, a hazard is disabled. That press is the terminal's: it works on the ground or in the air, and while hover is on cooldown, and it does not start a hover or touch the cooldown. Away from a terminal, or at a used one, `E` is the ability as before. Bolts at a terminal gets no terminal effect: `E` stays the ground pound, which only works airborne.

Courier art uses `public/entities.png` through the instanced sprite batch. Its six 32×32 pixel rectangles occupy one horizontal row, in this order: hazard, hazard disabled, payload, payload carried, terminal, terminal used. The fixed rectangle table lives in `src/gl/renderer.ts`; level JSON does not override it. If the atlas cannot load, a console warning is logged and the original solid red/grey, bronze and green/dim-green textures remain the fallback.

Example (from `public/levels/courier-1.json`):

```json
"hazards": [
  { "position": { "x": 10.0, "y": -2.55 }, "size": { "x": 0.7, "y": 0.5 }, "patrol": { "x0": 8.0, "x1": 12.0, "speed": 1.2 } },
  { "id": "laser-gate", "position": { "x": 20.0, "y": -1.0 }, "size": { "x": 0.4, "y": 3.6 } }
],
"payload": { "position": { "x": 3.0, "y": -2.6 }, "size": { "x": 0.4, "y": 0.4 } },
"terminals": [
  { "position": { "x": 17.0, "y": -2.4 }, "size": { "x": 0.6, "y": 0.8 }, "target": "laser-gate" }
]
```

The validator reports: unknown keys (with typo suggestions), bad vectors, a non-object `patrol` or non-numeric patrol fields, swapped endpoints, negative or zero patrol speed, a patrolling `position.x` outside its range, a terminal target that is missing, not an integer, out of range, or shifted by a skipped hazard, and a payload with no goals to deliver to. For platforms and launchers: a non-boolean `oneWay`, a non-object platform `patrol` or a missing / non-numeric one of its five fields (the platform stays static), negative or zero speed, a path with no length, a `position` off the path, and a launcher with no area or a missing / bad `velocity` (skipped).

Example (from `public/levels/courier-2.json`):

```json
"platforms": [
  { "position": { "x": 3.5, "y": -1.6 }, "size": { "x": 3.0, "y": 0.2 }, "oneWay": true, "label": "hatch" },
  { "position": { "x": 8.0, "y": -1.6 }, "size": { "x": 2.0, "y": 0.2 },
    "patrol": { "x0": 7.5, "y0": -1.6, "x1": 16.5, "y1": -1.6, "speed": 2.0 }, "label": "tram" }
],
"launchers": [
  { "position": { "x": 22.0, "y": -1.3 }, "size": { "x": 1.0, "y": 0.4 }, "velocity": { "x": 0.0, "y": 19.0 } }
]
```

### `doors[]`, `plates[]` and signals

| Field | Required | Type | Notes |
|---|---|---|---|
| `doors[].id` | yes | string | Non-empty, unique across doors and hazards. A door without one is skipped. |
| `doors[].position`, `size` | yes | `{x, y}` | The closed door's box. |
| `plates[].position`, `size` | yes | `{x, y}` | A trigger box, usually a thin strip on a floor. |
| `plates[].target` | yes | string | The door it opens or the hazard it disables while pressed. |
| `plates[].latch` | no | boolean | `true` = once pressed it stays pressed for the rest of the level load. |

A **door** is a solid box while closed and nothing while open (it does not slide; it is drawn faint when open). It is open while **any** source naming it is active: a pressed plate, or a used terminal (which never lets go). A door that should close stays open while a dog or a crate is inside its box and shuts on the first tick it is clear, so it never closes on anything. Events `DoorOpened` / `DoorClosed` (no sound yet).

A **plate** is pressed while **Bolts** (driven or idle; Volts is too light) touches it or a crate overlaps it, and lets go the tick neither does, unless it latches. `PlatePressed` fires on each press. A plate or terminal that names a hazard disables it while active, as terminals always did.

The validator reports a duplicate id, a `target` that names nothing (with the ids that exist), and a door nothing names (it can never open).

### `crates[]`

`{ position, size }`. A heavy box: solid to the dogs, it falls (same gravity, same terminal speed) until it rests on a platform, an closed door, or another crate (moving platforms do not hold crates; a crate landing on a dog carries or pushes it like a mover, never crushing it). It never moves sideways. It holds down any plate it overlaps. A ground pound landing on it **breaks** it, like a breakable platform (`Broke`); it does not come back until the level reloads, so a crate a puzzle needs is a crate the player can lose (`R` restarts). Courier-3 drops one through a breakable floor onto a plate.

### `cats[]`

| Field | Required | Type | Notes |
|---|---|---|---|
| `position`, `size` | yes | `{x, y}` | Its box; `position.y` is the line it walks on (put its bottom on a floor). |
| `patrol` | no | `{x0, x1, speed}` | Paces between `x0` and `x1`, as hazard patrols. Without it the cat sits still (and pounces in place). |
| `faceLeft` | no | boolean | Starts facing left. Default right. |

A cat is a trigger (never solid) with a fixed rule set, no randomness (constants in `CatStats`, `cpp/src/Types.hpp`):

1. **Patrol:** paces its range, facing the way it walks.
2. **Notice:** a dog **ahead** of it within 3.5 units, with its feet within 1.0 of the cat's, is seen; the cat stops and crouches for 0.45 s. A hovering Volts is not seen (hover passes over). It turns pink.
3. **Pounce:** a hop toward the way it faces (4.5 units/s across, 5 up), clamped to its patrol range, back down onto its line.
4. **Recover:** 0.6 s sitting where it landed, then back to patrol.

**Contact** with a cat in any state but stunned respawns that dog. A **ground pound** stuns every cat it touches on the way down, and on landing every cat within 1.6 units (centre to nearest edge, feet level): **stunned** for 3 s it is grey, harmless and can be walked through (`CatStunned`). The reliable play is to stand just outside a pounce's reach, let it pounce, and pound beside it while it recovers.

### `collectibles[]`

`{ position, size }`. Picked up by the first dog to touch one (`Collected`), counted in the mission results, gone for the rest of the level load (a respawn does not bring it back).

### `dialogue[]`

| Field | Required | Type | Notes |
|---|---|---|---|
| `position`, `size` | yes | `{x, y}` | The trigger box. |
| `text` | yes | string | The line (keep it short). |
| `speaker` | no | string | Shown before the line. |

The first time the **driven** dog enters a box (once per level load), the sim emits `DialogueTriggered` with its index and the shell shows the line at the bottom of the screen for a few seconds (`DialogueOverlay`; React state only on the trigger). Only the boxes reach C++; the text stays in TypeScript, index-aligned.

### `partner` (two dogs)

`partner: { x, y }` puts both dogs on the field: **Bolts** at `spawn` and **Volts** at `partner`, whatever character the previous level ended on. `C` swaps which dog the keys drive (`ControlSwapped`, the `switch` sound) instead of switching character. The other dog keeps simulating with no input: it stands where it was left (holding a plate down, waiting at a terminal), still falls, rides movers, can be caught by a cat. The dogs do not collide with each other. Checkpoints move both dogs' respawn point and `restoreCheckpoint` puts both on it; each dog respawns on its own. The camera follows the driven dog. With a `payload`, only the dog carrying it completes a goal; without one, either dog does.

### Mission results

The sim counts each run from the level load: `ticks` (1/60 s, frozen when the level completes), `respawns`, `collected` and the level's `collectibles` total. They arrive with the level-complete callback (`Game::setLevelCompleteCallback`) and from `Game::getResults()`; the complete screen shows time, respawns and collectibles against the level's best (see *Progress*).

### `camera`

All keys optional; omit the whole object for legacy X-only follow.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `followY` | boolean | `false` | Enable vertical follow. When false the camera Y stays at 0. |
| `verticalDeadzone` | number | `0.75` | Vertical distance the player can move before the camera follows. Clamped to `>= 0`. |
| `lookAheadY` | number | `0.8` | Vertical lead in the direction of travel. |

Wrong-typed keys are dropped individually (e.g. `"followY": "yes"` is ignored).

### `backgroundLayers[]`

Drawn in listed order (**farthest first**), before platforms and decor. Two kinds, chosen by `mode`; parallax layers and world layers can be mixed freely in one array. If the array is missing or yields no valid layers, one default parallax layer is used.

Common key: `image` (required, string) — URL relative to `public/`, e.g. `./background.webp`. Entries with empty/missing `image` are skipped. `mode` is `"parallax"` (default, so existing levels need no change) or `"world"`; any other value falls back to `"parallax"`.

#### `mode: "parallax"` (default)

Full-screen quads driven by camera scroll factors — good for atmosphere, not tied to platform coordinates.

| Key | Required | Type | Default | Notes |
|---|---|---|---|---|
| `scrollFactorX` | no | number | `0.4` | `0` = fixed to screen, `1` = moves with the world. |
| `scrollFactorY` | no | number | `0.0` | Needs `camera.followY` to have any visible effect. |
| `scale` | no | number | `1.0` | Clamped to `>= 0.01`. |
| `offsetY` | no | number | `0.0` | World units; shifts the layer vertically. |

**Panorama tip:** parallax layers tile horizontally, so use seamless/wrapping images for wide pans. Stack 2–3 layers with increasing `scrollFactorX` (e.g. 0.05 → 0.2 → 0.4) for depth. If an image fails to load, the level load falls back to the default background.

#### `mode: "world"` — painted panorama placed in world space

A single image occupying a fixed rectangle in world units, so painted ledges, ramps and landmarks can line up with real platform coordinates. It does **not** tile or wrap, and it is drawn through the sprite pipeline, so it respects alpha: paint sky as transparent and a parallax layer listed before it shows through.

| Key | Required | Type | Default | Notes |
|---|---|---|---|---|
| `position` | no | `{x, y}` | centre of `bounds` | **Centre** of the image, world units (same convention as platforms and decor). |
| `size` | no | `{x, y}` | bounds width × image aspect | Full width/height in world units. Both axes must be `> 0`. |
| `parallaxX` / `parallaxY` | no | number | `1.0` | `1` = locked to the world (platforms stay exactly aligned). `< 1` drifts slowly for depth. |

- **Fit to bounds:** omit `size` and/or `position` and the layer is fitted to the level `bounds` (width = bounds width, height from the image aspect ratio, centred on the bounds). With no explicit rectangle *and* no usable `bounds` the layer is skipped, and the validator reports an error.
- **Parallax stays grounded:** the effective camera is `centre + (camera − centre) × factor`, so the painting is exactly aligned with the platforms whenever the camera is at the image's centre and drifts by `(1 − factor) ×` the camera's distance from that centre. Use `1.0` wherever the player must read the art as terrain; use a small drift (e.g. `0.9`) only for backdrop landmarks.
- **Pixel scale:** world units are not pixels. At the default viewport (10 world units wide) a 1280px-wide screen shows ~128 screen px per unit, so aim for ≥ 64 image px per unit; a 58 × 16 unit pano at 64 px/unit is 3712 × 1024.
- **Camera coverage:** the viewport extends half a screen (5 units horizontally; `5 / aspect` vertically) beyond the camera position, and `bounds` clamps the *camera*. To avoid showing empty space, inset `bounds` from the image edges by those amounts, or keep a parallax layer underneath.
- **Alignment workflow:** pick a pixels-per-unit scale, map world → image pixels with `px = (x − (position.x − size.x/2)) × ppu`, `py = ((position.y + size.y/2) − y) × ppu`, and paint each ledge's top surface on a platform's top edge (`position.y + size.y/2`). `scripts/gen_demo_pano.py` does exactly this for the demo level, reading platform coordinates straight from the JSON.
- A world layer whose image fails to load triggers the same fallback as any background layer (default background, console error). The draw is skipped on frames where the image is entirely off screen.

Example (from `public/levels/demo-pano.json`):

```json
"backgroundLayers": [
  { "image": "./background.webp", "scrollFactorX": 0.08, "scrollFactorY": 0.02, "scale": 1.5 },
  { "mode": "world", "image": "./levels/demo-pano/pano.png",
    "position": { "x": 22.0, "y": 1.0 }, "size": { "x": 58.0, "y": 16.0 },
    "parallaxX": 1.0, "parallaxY": 1.0 }
]
```

The validator warns when parallax-only keys (`scrollFactor*`, `scale`, `offsetY`) appear on a world layer, or world-only keys (`position`, `size`, `parallaxX/Y`) on a parallax layer, since they have no effect.

### `decor[]`

Visual-only sprites; no collision, no effect on goals.

| Key | Required | Type | Default | Notes |
|---|---|---|---|---|
| `image` **or** `texture` | yes (one) | string | — | Alias of each other; `image` wins if both set. |
| `position` | yes | `{x, y}` | — | Center, world units. |
| `size` | no | `{x, y}` | derived | If omitted: height `1.0`, width = uv aspect ratio. Each axis is clamped to `0.1–20`. |
| `layer` | no | string | `mid` | `distant` (alias `far`), `mid`, `foreground` (alias `front`). Unknown values → `mid`. Draw order: distant → platforms/mid → … → foreground on top. |
| `parallaxFactor` | no | number | `1.0` | Applies to both axes. Alias: `parallax`. |
| `parallaxX` / `parallaxY` | no | number | `parallaxFactor` | Per-axis override. Aliases: `scrollFactorX` / `scrollFactorY`. |
| `uv` | no | `[x, y, w, h]` | whole image | Pixel rectangle within the source image (spritesheet cutout). Must be 4 finite numbers with `w, h > 0`, else ignored. |
| `offsetY` | no | number | `0.0` | Extra vertical shift in world units. |

Parallax semantics: the item is drawn with camera position × factor. `1.0` moves with the world, `< 1` appears distant (lags), `> 1` appears nearer than the playfield (foreground blur-style motion). A decor item whose texture fails to load is skipped with a console warning.

## Manifest: `public/levels/manifest.json`

```json
{ "levels": [ { "id": "test-1", "file": "test-1.json", "name": "…", "description": "…", "author": "…" } ] }
```

| Field | Required | Notes |
|---|---|---|
| `id` | yes | Unique key used for selection. Entries missing `id` or `file` are skipped. |
| `file` | yes | Filename inside `public/levels/`. |
| `name`, `description`, `author` | no | Fallbacks used when the level JSON lacks the same field (UI-level; the level file's `name`/`description` takes priority). |
| `music` | no | Music URL, used as supplied after trimming (relative URLs resolve against the page). Missing, blank or non-string uses `./background-music.mp3`. |
| `next` | no | Id of the level the *level complete* screen offers next. Trimmed; blank or non-string is dropped. |

If the manifest is missing/invalid, the game falls back to a single built-in `test-1` entry. The first valid entry is the default level; an unknown id also resolves to the first entry.

Each successful level load selects its manifest music. A new track replaces the loop only after fetching and decoding successfully; failures log a warning and leave the previous track running. Rapid switches cannot install a stale track or stack loops. Audio remains suspended until the first keydown. Music and SFX feed separate gains into a master gain; the volume slider changes the master only. SFX use eight reusable voice slots (oldest voice replaced when full); each playback needs a fresh one-shot Web Audio buffer source.

### The route: `next`

Only the level-complete screen follows `next` (`resolveNextLevel` in `src/game/session.ts`). The dropdown and `1`-`9` still jump to any level. When the entry has no `next`, or it names an id the manifest does not have, the screen shows no Next button and one line saying the route ends; it **never wraps** to the first level. An unknown id is also a `console.warn` when the level is completed. The shipped manifest chains `test-1 → demo-decor → demo-pano → courier-1 → courier-2 → courier-3 → courier-4` (the end); a test keeps it free of dangling ids and loops.

### Progress (`localStorage`)

Kept in the browser only, under the key `bolts-and-volts:progress:v2`: `{ "completed": [levelId, ...], "checkpoints": { levelId: index }, "bests": { levelId: { "ticks", "respawns", "collected", "collectibles" } } }`. No server, no account. A missing, unreadable or blocked store just means no progress. A value under the old `bolts-and-volts:progress:v1` key (no `bests`) is migrated on the first load and its key removed.

- **Boot** starts at the first manifest entry not in `completed`, or the first entry when all are. Ids no longer in the manifest are ignored.
- **Completing** a level adds it to `completed`, forgets its checkpoint, and merges the run into its `bests`, field by field (fastest time, fewest respawns, most collected; not necessarily from one run). A checkpoint is saved as soon as it is entered.
- **Loading a level** (boot, dropdown, `1`-`9`, Next) puts the player back on that level's saved checkpoint via `Game::restoreCheckpoint(index)` after `loadLevel`. Only the position is restored: velocity, character and ability timers start fresh, and hazard / terminal / goal / payload state is the fresh level's. **`R` and the overlay's Reload restart** the level from its spawn and forget its checkpoint.
- **Reset progress** (top-right) removes the key and reloads the first level from its spawn.

### Pause

`Escape` (or the Start button, or the touch pause button) toggles a pause: no input or ticks reach the simulation, the last snapshot keeps drawing under a small overlay. A tab that goes to the background pauses too, and stays paused when it comes back until Resume. Reaching a goal pauses too, on the complete screen, where `Escape` does nothing; Reload, Next, the dropdown and `1`-`9` end the pause. A press made while paused (`C`, a jump) is dropped, not saved for the resume.

## Minimal working example

Collision + spawn + goal; everything else defaults.

```json
{
  "name": "Minimal",
  "spawn": { "x": 0.0, "y": -1.0 },
  "bounds": { "min": { "x": -5.0, "y": -8.0 }, "max": { "x": 25.0, "y": 8.0 } },
  "platforms": [
    { "position": { "x": 0.0, "y": -3.0 }, "size": { "x": 12.0, "y": 0.4 } },
    { "position": { "x": 10.0, "y": -2.0 }, "size": { "x": 3.0, "y": 0.3 } }
  ],
  "goals": [
    { "position": { "x": 10.0, "y": -1.0 }, "size": { "x": 1.0, "y": 1.0 } }
  ]
}
```

Then register it in `manifest.json` (`{ "id": "minimal", "file": "minimal.json" }`), and add `"next": "minimal"` to the entry that should lead to it.

## Richer example (layers + decor + camera)

Condensed from `public/levels/demo-decor.json` (see that file for the full level):

```json
{
  "name": "Decor Depth Demo",
  "spawn": { "x": -2.0, "y": -1.5 },
  "bounds": { "min": { "x": -6.0, "y": -10.0 }, "max": { "x": 56.0, "y": 10.0 } },
  "camera": { "followY": true, "verticalDeadzone": 0.9, "lookAheadY": 1.0 },
  "backgroundLayers": [
    { "image": "./background.webp", "scrollFactorX": 0.08, "scrollFactorY": 0.02, "scale": 1.5, "offsetY": 0.0 },
    { "image": "./background.webp", "scrollFactorX": 0.2,  "scrollFactorY": 0.08, "scale": 1.25, "offsetY": -1.2 }
  ],
  "platforms": [
    { "position": { "x": 0.0, "y": -3.0 }, "size": { "x": 12.0, "y": 0.4 } },
    { "position": { "x": 8.0, "y": -2.9 }, "size": { "x": 0.8, "y": 0.8 }, "visual": false }
  ],
  "decor": [
    { "image": "./background.webp", "position": { "x": 4.0, "y": 0.4 }, "size": { "x": 6.0, "y": 2.8 },
      "layer": "distant", "parallaxX": 0.18, "parallaxY": 0.08 },
    { "texture": "./platform.png", "position": { "x": 7.9, "y": -2.1 }, "size": { "x": 1.2, "y": 1.2 },
      "layer": "mid", "parallaxFactor": 1.0, "offsetY": -0.1 },
    { "image": "./wazzy_spritesheet.png", "position": { "x": 25.5, "y": -2.2 }, "size": { "x": 1.6, "y": 1.6 },
      "layer": "foreground", "parallaxX": 1.05, "parallaxY": 1.02, "uv": [0, 0, 64, 64] }
  ],
  "goals": [ { "position": { "x": 49.0, "y": 1.6 }, "size": { "x": 1.5, "y": 1.2 } } ]
}
```

`public/levels/courier-1.json` is the reference for hazards, a payload and a terminal; `public/levels/courier-2.json` for one-way platforms, a moving platform and a launcher.

`public/levels/test-1.json` is the reference for a pure-collision level: it uses only `name`, `description`, `spawn`, `bounds`, `platforms` (with `label`) and `goals`.

## Asset folder convention

Image paths in level JSON are URLs resolved **relative to `public/`** (not relative to the level file), written with a leading `./`. Both `background.webp` and `levels/demo-pano/pano.png` therefore work with no code changes.

```text
public/
  background.webp, platform.png, wazzy*.png   # shared/global art
  levels/
    manifest.json
    test-1.json
    demo-decor.json
    demo-pano.json
    demo-pano/                # level-specific art, named after the level id
      pano.png
    voltage-valley/           # e.g. future maps
      bg-pano.png
      bg-mountains.png
      props/...
```

Rules of thumb:
- Art used by a single level lives in `public/levels/<level-id>/`; art used by several levels stays at the `public/` root.
- Reference it as `./levels/<level-id>/<file>.png` (e.g. `"image": "./levels/demo-pano/pano.png"`).
- Keep the level JSON itself directly in `public/levels/` (`manifest.json` `file` entries are relative to that folder). Moving a level into its own folder (`<id>/level.json`) is a possible future step and is not supported by the manifest today.
- Existing root-level paths keep working; migrate a level only by moving its files and updating its paths together.
- The reference example is `demo-pano`: its panorama is `./levels/demo-pano/pano.png`.

## Authoring checklist for a new map

1. Put shared art in `public/` (`./file.png`) and level-specific art in `public/levels/<level-id>/` (see [Asset folder convention](#asset-folder-convention)).
2. Set `bounds` a bit wider than your platforms so the camera clamps sensibly.
3. For tall levels, enable `camera.followY` and give background layers a small non-zero `scrollFactorY`.
4. Add the file to `manifest.json`, run `npm run dev`, and pick it from the level dropdown (`R` reloads the level). Or build it in the editor (`?edit`), save it to `public/levels/`, then add it to the manifest.
5. Check the browser console for `[level …]` errors/warnings after each load (field-path messages from the validator, plus `Failed to load decor texture` for images that don't exist).
