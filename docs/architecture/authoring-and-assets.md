# Authoring hotkeys, level format summary, coordinates and assets

Moved out of `CLAUDE.md`. The authoritative level format is [`level-format.md`](./level-format.md); the editor is [`level-editor.md`](./level-editor.md).

## Level-authoring hotkeys
For building levels use the editor (`?edit`, **Edit level** in the game; see `docs/architecture/level-editor.md`). The in-game aids below remain for checking a level against its art.
`G` grid, `Shift+G` grid spacing (1 / 0.5 / 0.25), `H` authoring mode (HUD with mouse→world coords, strong platform outlines, dimmed player/particles, snap marker), `P` copy a platform JSON snippet at the snapped cursor (authoring mode only). State lives in `useAuthoringTools` refs; keys in `src/game/hotkeys.ts`; coordinate math in `src/lib/authoring.ts`; drawing in `paintAuthoringOverlay` (`src/gl/overlays.ts`). `K` cull debug (visible-rect culling is render-only; `src/lib/culling.ts`, shrunken rect + drawn/total counters). Existing keys (the first four are actions, rebindable in Settings, plus gamepad and touch): `R` restart (reload the JSON from the spawn, forgetting the saved checkpoint), `C` character (on a two-dog level: swap which dog you drive; it reaches the sim as `InputState::swap`), `E` ability, `Esc` pause; `1-9` level switch is fixed.

## Level format (`public/levels/*.json`)
Full schema: [`docs/architecture/level-format.md`](./level-format.md)

```json
{
  "spawn": { "x": 0.0, "y": -1.0 },
  "bounds": { "min": { "x": -10.0, "y": -10.0 }, "max": { "x": 20.0, "y": 10.0 } },
  "platforms": [ { "position": { "x": 5.0, "y": -2.0 }, "size": { "x": 110.0, "y": 0.2 } } ],
  "goals":     [ { "position": { "x": 16.0, "y": 2.0 }, "size": { "x": 1.0, "y": 1.0 } } ]
}
```
Levels are fetched at runtime from `/levels/<name>.json` normalized, and passed to `Game::loadLevel` as a [level blob](./level-blob.md).
Optional `hazards` (with an optional `id`), `payload` and `terminals` (`target`: a door or hazard id; the old `disablesHazard` index still loads, deprecated) (see the schema doc; `public/levels/courier-1.json` uses all three). Platforms take optional `oneWay: true` and `patrol: { x0, y0, x1, y1, speed }` (a moving platform), and optional `launchers: [{ position, size, velocity }]` set the player's velocity on entry; `public/levels/courier-2.json` needs all three. A payload makes the goals require carrying it; levels without one complete on touch as before. Optional `checkpoints` (same shape as goals) set the respawn point. A manifest entry's optional `next` is the complete screen's target (no `next`, or an unknown id: the route ends, no wrap); progress (finished levels, the active checkpoint per level, the best results per level) lives in `localStorage`.
World verbs: platforms take optional `breakable: true` (a ground pound destroys it); `doors: [{ id, position, size }]` open while a `plates: [{ position, size, target, latch? }]` entry (pressed by Bolts or a crate) or a used terminal names them; `crates: [{ position, size }]` fall, hold plates and break under a pound; `cats: [{ position, size, patrol?: { x0, x1, speed }, faceLeft? }]` patrol, notice, pounce, and a pound stuns them; `collectibles` count in the mission results; `dialogue: [{ position, size, text, speaker? }]` shows a line once; `partner: { x, y }` puts Volts on the field beside Bolts and `C` swaps control. `public/levels/courier-3.json` needs breakables, the crate/plate/door and a cat; `courier-4.json` needs both dogs and a terminal opening a door by id. Their scripted solutions run against the real WASM in `tests/unit/levelSolutions.test.ts` (through `tests/unit/wasmHarness.ts`; skipped when the module is not built).
Optional `killY` (world y) is the kill plane: a player wholly below it respawns; the default is 8 units under `bounds.min.y` (see Kill plane above).
An optional `"camera"` block supports per-level camera tuning: `followY`, `verticalDeadzone`, and `lookAheadY`.
Without a `"camera"` block, behavior remains backward-compatible and the camera only follows X.

## Coordinate system
World units are used throughout (not pixels). The viewport shows 10 world-units across the canvas's backing-store width, with the height following the canvas aspect ratio (no letterboxing). Positive Y is up. Player collision and camera positions come from WASM; the renderer lowers a dog by its frame's `foot` (`public/atlas.json`) so the feet meet the collision box.

## Assets (`public/`)
- `atlas.png` + `atlas.json` — every dog pose and world entity (hazards, payload, terminals, doors, plates, crates, collectibles, launchers, cats). Built from `art/source/atlas/` by `npm run pack:atlas` (`scripts/pack_atlas.mjs`, `sharp` as a dev dependency); commit both outputs (a unit test fails when they are stale). `atlas.src.json` names each animation and how many equal frames its `<name>.png` holds side by side, so real art is a matter of replacing PNGs (any frame size; cats face right). Each frame's `foot` (transparent rows under the feet) is measured by the packer and lowers a dog onto its collision box. `src/lib/atlasSchema.ts` validates it; the game does not start without it. The frame of a dog animation comes from the simulation (idle steps 2, run 4). Today's art is a placeholder pass: fall, pound and hover repeat the jump pose and the world entities are flat colours.
- `wazzy_spritesheet.png` — the old dog sheet; only `demo-decor.json` (as decor) and `scripts/gen_pwa_icons.py` use it.
- `platform.png` (512×512; a platform repeats it along its width in tiles of about 2 world units, the full texture height over the platform's height; decor `uv` is in these pixels), `background.webp` (4096×720, lossy q90; the shader uses only its aspect) — textures drawn by the two shader programs. Their full-size masters (`art/source/`, not shipped, with `wazzy_spritesheet-2048.png`) are rebuilt into `public/` by `scripts/optimize_assets.py`. **Asset budget:** `npm run check:assets` (7 MiB total, 256 KiB per file unless listed by name in `scripts/check-asset-budget.mjs`, no `*_orig.*` or source formats in `public/`); put masters in `art/source/` and keep each SFX short (the old 47.6 s `jump.mp3`/`land.mp3` were 46.9 s of silence).
- `background-music.mp3` — default music, selected per level on load. It loops from its end to its start, so keep dead air off both ends (the shipped track ends on its fade-out; 1.85 s of trailing silence was cut with `ffmpeg -t 116 -c copy`, no re-encode).
- `audio/` — the sound effects and their table, `audio/sfx.json` (sound name → `file`, `gain` 0–2, `pitchJitter` ± fraction of playback rate, `voices` max simultaneous copies; validated with Valibot in `src/audio/sfxTable.ts`, a bad entry is dropped and named in the console). The names are the ones `Game::dispatchEvents` passes to `playSound` (`cpp/src/Game.cpp`); a unit test fails when the two lists differ, when a file is missing or when a file is unused. Every sim event that is a gameplay moment has one (jump, land, ground_pound, hover, switch, respawn, payload_pickup, terminal, plate, door_open, door_close, cat_notice, cat_stun, collect; `Broke` reuses `land`; `PoundImpact`, `HoverTick`, `Running`, checkpoints, goals and dialogue have none). `jump.mp3` (0.75 s) and `land.mp3` (0.40 s) are hand-made; the rest are synthesized by `scripts/gen_sfx.py` (numpy + ffmpeg; reproducible, edit the recipes and re-run). To add a sound: a recipe, a table entry, a `playSound("name")` line.
- `wazzy.png` is *not* dead — `public/levels/demo-decor.json` references it via the `decor` array (see Known Issues below).


## Known issues (audit of 2026-09-07, refreshed 2026-12-16)

Moved from `CLAUDE.md`; each bullet below is the original text, followed by where it stands now.

- **CI added (2026-11-19).** `.github/workflows/ci.yml` runs native sim tests (`npm run test:sim`, before emsdk is installed), release WASM build, lint, `tsc -b`, unit and e2e tests on push/PR to `main` (emsdk pinned to 6.0.13). Now confirmed in use (see the status below). em++ flags live in `cpp/emscripten-*.response` (see `cpp/README.md`).
- **This file had drifted.** As of this audit it hadn't been updated in ~78 days despite ongoing commits, and `AGENTS.md`'s "Known Issues" list had three already-fixed items still listed as open (a `Game.cpp` compile error, a duplicate `App.tsx`, a hardcoded SFTP credential in `deploy.py` — all fixed). Fixed here and in `AGENTS.md`; worth rechecking both periodically against the actual code.
- **`decor` / `backgroundLayers` level fields aren't documented above.** `public/levels/demo-decor.json` (listed in `public/levels/manifest.json`, selectable in the level dropdown) uses `"decor"` and `"backgroundLayers"` arrays, fully handled client-side by `extractDecorConfigs` / `extractBackgroundLayerConfigs` in `src/lib/levelData.ts` and drawn by `SceneComposer` (`src/gl/scene.ts`) and `Programs.drawParallax` (`src/gl/programs.ts`) — but the "Level format" section above only documents `spawn`/`bounds`/`platforms`/`goals`/`camera`. These fields never reach `Game::loadLevel` in C++; they're TS-only. `docs/plans/PLAN.md` §1 lists documenting this schema as a not-started roadmap item.

**Status, 2026-12-16:** CI is confirmed in use (`.github/workflows/ci.yml`, plus a real-WASM lane: `npm run test:e2e:real`). The
drifted-docs bullet is resolved (the guide was split: `CLAUDE.md` is the short rules, the per-module reference is in
[`cpp-sim.md`](./cpp-sim.md) and [`ts-shell.md`](./ts-shell.md)). The `decor` / `backgroundLayers` fields are documented in
[`level-format.md`](./level-format.md) (field table, "TS-only data"). No known blockers are open.
