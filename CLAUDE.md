# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Documentation Map

- Docs hub: [`docs/README.md`](./docs/README.md)
- AI index: [`docs/ai/README.md`](./docs/ai/README.md)
- AGENTS guide: [`AGENTS.md`](./AGENTS.md)
- Grok guide: [`grok.md`](./grok.md)
- Copilot guide: [`.github/copilot-instructions.md`](./.github/copilot-instructions.md)
- Roadmap plan: [`docs/plans/PLAN.md`](./docs/plans/PLAN.md)
- Changelog: [`CHANGELOG.md`](./CHANGELOG.md)

## Project Overview

Bolts & Volts (previously referred to as WASM-Venture) is a browser-based 2D platformer. The character Wazzy (a dog robot) is controlled via arrow keys and Space. Game logic runs in C++ compiled to WebAssembly via Emscripten; TypeScript/React bridges the WASM module to a WebGL2 canvas renderer.

## Build & Dev Commands

```bash
# Install dependencies
npm install

# Run dev server (also compiles WASM first)
npm run dev

# Build WASM only
npm run build:wasm        # release (-O3); `npm run dev` uses build:wasm:debug

# Full production build
npm run build

# Lint
npm run lint

# Tests
npm run test
npm run test:e2e
npm run test:sim          # native C++ simulation tests (host g++/clang++; no emsdk, no browser)
npm run check:assets      # size budget for public/ (scripts/check-asset-budget.mjs; runs first in CI)

# Preview production build
npm run preview
```

**Prerequisite:** Emscripten (`em++`, from emsdk 6.0.13) must be on `PATH` for any command that compiles WASM. The `build:wasm` script outputs `src/wasm/main.js` + `main.wasm`. The Playwright smoke test does not require `emcc` because it stubs the WASM module. `npm run test:sim` needs only a host C++17 compiler (`scripts/test-sim.sh`, output in `build/native/`).

## Architecture

### Data flow
```
C++ (Game logic) → Emscripten → src/wasm/main.js + main.wasm
                                      ↓
                            src/wasm/loader.ts   (TypeScript interface + module loader)
                                      ↓
                      src/game/loop.ts  (rAF, fixed 1/60 step, one snapshot read per frame)
                           ↙                  ↘
              src/gl/renderer.ts          src/components/GameCanvas.tsx
              (WebGL2 rendering)          (React shell: level select, volume, overlays; no per-frame state)
```

Layering: C++ owns physics, collision, abilities, camera, goals and particle simulation. `src/gl` owns GL only. `src/game/loop.ts` owns the per-frame work and never touches React state. React re-renders only on level change, volume, hotkey toggles and level complete — per-frame HUD text is written to DOM refs.

### C++ side (`cpp/src/`)
- `sim/Simulation.hpp / .cpp` — the deterministic platformer core: player body, platforms (solid, one-way, moving), goals, hazards (static or patrolling), the payload, terminals, launchers, character + ability, camera follow, animation state. **No emscripten include, no RNG, no JSON** — it takes an already-parsed `LevelSpec`. Built into the WASM and, on its own, into the native tests.
- `sim/PlatformGrid.hpp / .cpp` — the platform broadphase: a uniform grid (4-unit cells, doubled past 65,536 cells) built once in `Simulation::loadLevel`. `query` returns ascending candidate indices for a box; very large or non-finite platforms sit on an always-tested list. Static platforms only: `build`'s `skip` mask leaves movers out, and the sim merges their indices (`moverIndices_`) into every resolve's candidates, so the walk stays in index order.
- `sim/SimEvent.hpp` — what a sim call produced (`Jumped`, `Landed`, `PoundStarted`, `PoundImpact`, `HoverStarted`, `HoverTick`, `Running`, `CharacterSwitched`, `GoalReached`, `Respawned`, `PayloadPickedUp`, `TerminalUsed`, `CheckpointReached` (carries the checkpoint `index`), `Launched` (carries the launcher `index`)), drained with `drainEvents`. The sim never reads them back.
- `Game.cpp / Game.hpp` — the embind adapter: `loadLevel` copies `val` fields into a `LevelSpec` (`readPlatforms` takes `oneWay` and a five-number `patrol`, `readLaunchers` needs a `velocity`), `handleInput`/`update` forward to the sim, `dispatchEvents` turns events into particles, sound names (`jump`, also for `Launched`, `land`, `ground_pound`, `hover`, `switch`) and the level-complete callback, `captureFrame` packs the snapshot. Gameplay rules belong in the sim, not here.
- `ParticleSystem.hpp` — cosmetic only, fed by sim events (`onEvent`); owns a seeded xorshift32 (`ParticleRng`). Not used by the native tests.
- `Types.hpp` — shared structs (`Vec2`, `Platform` (with `oneWay` and an optional `PlatformPatrol`; goals and checkpoints reuse it and ignore both), `Launcher`, `Hazard`, `Payload`, `Terminal`, `InputState`, `AnimationState`, `PlayerState`), tuning (`Physics`, `CharacterStats`) and `FrameLayout`, the float layout of the per-frame snapshot.
- **Tick order** (`Simulation::update`): buffered/coyote jump → horizontal accel → ability and buffer timers → gravity (skipped on the takeoff tick; the tuned jump heights assume it) → vertical move + resolve, which **sets grounded** and `groundPlatform_` (gravity also runs while standing so the small step down re-detects the floor) → horizontal move + resolve → moving platforms (move + carry/push, substepped) → launcher overlap → landing/coyote bookkeeping → hazard patrol, then hazard overlap (respawn at `respawnPoint_`, payload back on its pad), else the kill plane (same respawn, plus a camera snap) → checkpoints → payload pickup/carry → animation → camera → goals (only while the payload is carried, if the level has one). Landing events fire on the tick of contact.
- **Courier entities:** hazards, the payload and terminals are triggers (strict overlap, never solid). The ability-key edge goes to a terminal first when Volts overlaps an unused one (any cooldown, grounded or not), else to `useAbility`; Bolts never uses terminals. A respawn resets the player, ability and payload only; hazard/terminal/goal state lasts until the next `loadLevel`. **Checkpoints** (`LevelSpec::checkpoints`, same boxes as goals) are triggers too: the first tick of overlap sets `respawnPoint_` to the box centre and emits `CheckpointReached`; they re-arm after the player leaves (`checkpointInside_`), and a respawn silently re-syncs that contact so landing on one does not repeat. `loadLevel` stays a pure reset (no checkpoint); the shell re-applies a saved one with `Simulation::restoreCheckpoint(index)` / `Game::restoreCheckpoint` (player on it, at rest, camera snapped, no event; false for an unknown index). `Game::setCheckpointCallback(cb)` reports the index.
- **Traversal verbs:** a `oneWay` platform only stops a body whose feet were at or above its top before the (sub)step and that is not rising (`pushOutVertical`); the horizontal resolve skips it. A platform with a usable `patrol` becomes a `Mover` (path distance + direction, built in `loadLevel`, starting at the path point nearest its `position`; zero speed or length stays static). `moveMovers` advances each in `carrySubsteps` (the vertical half-thickness rule on both axes): a rider (`grounded && groundPlatform_ == index`) gets each step's delta, then resolves against static platforms only (a blocked axis stops carrying for the tick; with static footing under the feet, `hasStaticFooting`, no sideways carry); a non-rider it runs into is pushed out along its motion; a solid mover still overlapping the player afterwards is ghosted (`moverGhost_`, skipped by resolves until the overlap ends), so movers never crush. Launchers are triggers like checkpoints (`launcherInside_`, re-armed after leaving, re-synced silently on respawn): entering one replaces the whole velocity, clears grounded and coyote, and disarms the jump cut (`jumpCutArmed_` is set by jumps only); it does not end an active pound. Launchers run before hazards, so a pad inside a hazard launches and then respawns.
- **Kill plane and fall speed:** `LevelSpec::killY` (JSON `killY`, world y) is the plane below which a player whose *whole body* is under it respawns (`fellOutOfLevel`); absent or non-finite it is derived in `loadLevel` (`deriveKillY`): `Physics::KILL_MARGIN` (8) under `bounds.min.y`, else under the lowest platform edge (a mover counts at its path's low end), else none (`Simulation::killY()` reports what is in force). A respawn point that is itself past the plane never counts as a fall, so a bad `killY` cannot respawn every tick. `applyGravity` clamps `vy` to `Physics::TERMINAL_FALL_SPEED` (-20); the ground pound (-12) and jump arcs never reach it.
- **Horizontal speed:** `applyHorizontalAcceleration` moves `vx` towards the held direction's target (±move speed) with no clamp, since that cannot overshoot. A body already over move speed *in the held direction* (a sideways launch) is not accelerated: it bleeds at the friction rate (`GROUND_DECEL` / `AIR_DECEL`) down to move speed and no further, the same as releasing the key would; steering against it brakes at the acceleration rate.
- **Collision details:** a vertical move longer than half of (player half-height + thinnest platform half-height) is split into substeps so fast falls cannot pass, or be pushed, through thin platforms (normal play is one step). Overlaps of ≤ `CONTACT_EPSILON` (1e-4) are contact, not penetration — without it, float rounding of the resting height makes the horizontal pass eject the player to a platform edge (e.g. test-1's spawn floor). Both resolves (`Simulation::resolvePlatforms`) walk only the grid's candidates, but in the same ascending index order as a full walk of the list: after each push they query again and carry on past the index that pushed, so results are bit-identical to the linear scan (each vertical substep queries afresh). Order matters when the body overlaps two platforms, so keep it.
- **Frame snapshot:** `Game::captureFrame()` packs player, camera, anim state (`PlayerState` as an int), character, ability, hazards, payload, terminals (x, y, w, h, flag), movers (platform index, x, y; `MOVER_COUNT` in slot 18) and particles into one `std::vector<float>`. Platforms, goals and launchers are **not** in it: they are static for the life of a `loadLevel`, so the TS side draws the arrays it passed in (`SceneAssets.platforms` / `goals` / `launchers`, set in `GameCanvas` right after `game.loadLevel`); the loop writes each mover's position into `SceneAssets.platforms` (`applyMovers`). Header slots 12-13 (the old counts) and 19 are reserved zeros. `framePtr()` gives its heap address. JS views it via `HEAPF32` (exported with `-sEXPORTED_RUNTIME_METHODS=HEAPF32`). `FrameLayout` and `FRAME` in `src/game/snapshot.ts` must change together.
- **Fixed step:** `Game::update` is called with exactly 1/60 s by the TS loop (up to 4 ticks per rendered frame, then backlog is dropped). Its 33 ms clamp (`Simulation::MAX_STEP`) is only a guard.
- **Native tests:** `tests/native/sim_tests.cpp` (doctest, vendored at `tests/native/third_party/doctest/`) drives `Simulation` tick by tick (`handleInput` then `update(1/60)`). Built with `-ffp-contract=off` (wasm has no FMA), so native positions match the WASM build bit for bit (checked on walk/jump/pound/hover traces, 2026-11-20). Add a case there with any change to movement, collision or abilities.
- The WASM module is exported as an ES6 factory called `createWasmModule`. The legacy `game.js` / `window.createGameModule` loader paths were removed.

### TypeScript/React side (`src/`)
- `wasm/loader.ts` — TypeScript interfaces mirroring the C++ embind exports; `loadWasmModule()` dynamic-imports `src/wasm/main.js` and calls its default factory. `loadLevel` takes a `CoreLevel`.
- `game/snapshot.ts` — snapshot layout (`FRAME`), `AnimState`, `FlagBox` (hazard enabled / payload carried / terminal used), `MoverView` (platform index + position), and `readFrame`, which decodes into a reused `FrameState` (no per-frame allocation). Re-wrap the heap view every frame (`viewFrame`): memory growth detaches the old buffer.
- `game/loop.ts` — `startGameLoop` (rAF → fixed-step `handleInput`/`update` → `captureFrame` → `applyMovers` → `drawScene`) and the pure `advanceAccumulator` / `applyMovers` (writes the snapshot's mover positions into `SceneAssets.platforms` in place). Option `paused: () => boolean` (also an argument of `advanceAccumulator`): while true no `handleInput`/`update` run, banked time is dropped, and the last snapshot is still drawn.
- `game/session.ts` — `createLoadSequence` (latest-wins guard: `loadLevelData` takes `begin()`'s `isCurrent` and checks it after every `await`, so a slow earlier level switch cannot overwrite a newer one; a superseded load resolves false and the reload wrapper leaves the pause alone) and the campaign rules `GameCanvas` calls, pure and unit-tested: `resolveNextLevel` (the complete screen's target from the manifest `next`; never wraps), `createPauseControl` (`playing` / `paused` / `complete`; Escape toggles only the first two, a level load resumes), and progress in `localStorage` (`PROGRESS_KEY`, `loadProgress` / `saveProgress` / `clearProgress`, `withCompleted`, `withCheckpoint`, `startingLevel`). The component mirrors the phase into React state only on transitions. `SceneAssets` holds the level's geometry (`platforms`, `platformVisualFlags`, `goals`, `launchers`) next to its textures; before the first level it is `DEFAULT_PLATFORMS` (`lib/levelData.ts`), which mirrors `defaultLevel()` in `Game.cpp` (a unit test compares the two).
- `game/characters.ts` — presentation table for Bolts/Volts (name, ability name, sprite tint), indexed by the snapshot's `character`. Both dogs share the one spritesheet; the tint is what tells them apart, and the HUD accent is derived from it. No tuning here.
- `game/abilityHud.ts` + `components/AbilityHud.tsx` — the ability overlay (character, ability, ready/active/cooldown, 0..1 bar from `getAbilityCooldownPercent`). The component renders static markup once; `createAbilityHudWriter` fills it from the snapshot each frame, touching the DOM only when a value changed (no React state). The bar is the sim's percent as is: empty when ready, full while active, draining over the cooldown. A ground pound ends on landing, so from a low jump its `Active` lasts only a few ticks.
- `game/input.ts` — `KeyboardInput`, held-key state for the simulation. It cancels the browser default of Space and the arrows on both key edges (never with Ctrl/Meta/Alt, never in text fields), so a focused button, dropdown or slider cannot act on a game key; it releases every held key on window `blur` and when the tab is hidden. `isPlainPress` (no Ctrl/Meta/Alt, no auto-repeat) gates the one-shot hotkeys, which stay as keydown handlers in `GameCanvas` (R, C, digits and the authoring keys all use it). `GameCanvas` also gives focus back to the canvas (`tabIndex={-1}`) after the dropdown, slider or a button is used.
- `game/levelAssets.ts` — turns parsed background/decor configs into texture-backed layers (cached per URL).
- `lib/levelData.ts` — `normalizeLevelData` and the decor/background parsers: level JSON → `CoreLevel` (for C++, including `hazards`, `payload`, `terminals`, `launchers` and `CorePlatform`'s `oneWay` / `patrol`) + TS-only render data.
- `gl/renderer.ts` — `Renderer` class: creates an opaque, non-MSAA, depth-less WebGL2 context (`CONTEXT_ATTRIBUTES`; `desynchronized` is requested with one retry without it), compiles GLSL shaders, manages two WebGL programs (sprite and background) each with a VAO bound alongside the program, loads textures, computes per-frame foot anchors from spritesheet pixel data, draws scene each frame. Sprites are batched: `drawScene` culls on the CPU (`lib/culling.ts`), pushes every sprite in paint order into a `SpriteBatch` (`gl/spriteBatch.ts`, pure: records in, same-texture instance ranges out; unit-tested) and `flush` uploads the instance buffer once and issues one `drawArraysInstanced` per consecutive same-texture run (`getDrawStats()` counts them). Runs are never reordered. Decor and world background layers keep their parallax by shifting the instance by `camera - effectiveCamera`, since the batch has one `u_camera_position`. **Context loss:** `webglcontextlost` is `preventDefault`ed and reported through `isContextLost()` / `onContextChange` (the loop stops on `lost`, restarts with a fresh clock on `restored`); `restore()` reruns `initGL` (programs, VAOs, buffers, one-time state, projection) and re-uploads every texture into the same `TextureObject` from its recorded source (`textureSources`), so level assets and the loader's cache need nothing. `createWebGL2Context` retries without `desynchronized` whether `getContext` returns null or throws. Constant GL state (blend, depth/scissor off, `UNPACK_ALIGNMENT`) is set once at init; the projection and viewport are rebuilt in `resize()`. Red/green collision boxes are off by default (`setCollisionDebug`). Hazards, terminals and the payload use state-specific entity atlas rectangles (`SceneEntities` passed to `drawScene`, with solid-colour fallback; the payload is drawn after the player); launchers (from `SceneAssets`) remain amber quads; all count as `entities` in the cull stats. One-way platforms use the platform texture at `ONE_WAY_PLATFORM_ALPHA`; movers are ordinary platforms drawn wherever `applyMovers` put them. The player alone is tinted per character (`drawScene`'s `playerTint` → its own instance's `a_tint`; every other instance is untinted, so nothing can inherit it). Authoring dimming is likewise per-instance alpha.
- `gl/shaders/` — two shader pairs: `tex.vert/frag.glsl` (instanced sprites: per-vertex unit quad at locations 0-1, per-instance `a_model` (centre, size), `a_frame` (frame px), `a_sheet` (sheet px, flip, alpha) and `a_tint` (RGB multiplier plus a 0..1 amount of the sample's own hue to drop first) at locations 2-5, 16 floats, matching `INSTANCE_FLOATS` in `spriteBatch.ts`; only `u_projection`, `u_camera_position` and `u_texture` are uniforms) and `background.vert/frag.glsl` (parallax scrolling background quad).
- `audio/AudioManager.ts` — wraps Web Audio API; music and SFX gains feed the master gain controlled by the slider. `playMusic(url)` loads and swaps a single loop from manifest `music` (default `./background-music.mp3`), retaining the previous track on failure; first keydown unlocks the context. Eight reusable SFX voice slots bound concurrent playback (buffer sources are one-shot). SFX names (`jump`, `land`, `ground_pound`, `hover`, `switch`, one `public/<name>.mp3` each, loaded from `SFX_URLS` in `GameCanvas.tsx`) are fired by a JS callback registered with `Game::setSoundCallback`; `playSfx` ignores a name with no buffer.
- `lib/assetUrl.ts` — `assetUrl(path)` puts a `public/` file under `import.meta.env.BASE_URL` (`./` in the shipped build, `/bolts/` under `--base /bolts/`). Manifest and level fetches use it; never write a root-absolute `/levels/...`. Level-JSON image paths and the shell's textures stay `./`-relative to the page, which resolves the same way.
- **Start-up states** (`GameCanvas`): sounds load beside the module and textures via `AudioManager.loadSfxBank` (never rejects; failures are named in a status line, "Loading sounds…" while pending) and never delay the first frame. `boot` (`loading` / `ready` / `error`) drives a full-page overlay: "Loading…" until the first level is in, or the error message with a *Reload page* button (`data-testid="boot-overlay"`). The level dropdown only works once boot is done (`reloadLevelRef` is set last), which the overlay now makes visible.
- `lib/canvasSize.ts` — `observeCanvasSize` reports the canvas's backing-store size (CSS content box × `min(devicePixelRatio, 2)`) on `ResizeObserver` and DPR changes; `backingStoreSize` is the pure part (unit-tested).
- `components/GameCanvas.tsx` — mounts the canvas, loads the WASM module/level/assets, starts the game loop, owns level select, volume, hotkeys and the level-complete overlay. No `useState` is set per frame. The canvas has no fixed `width`/`height`; the game loop applies the latest observed size via `renderer.resize()` right before drawing. The canvas is `position: absolute` in its wrapper on purpose: in flow, its intrinsic size (the backing store) feeds back into the flex layout and the box ratchets larger.
- `components/App.tsx` — top-level React shell (minimal). (The old duplicate `src/App.tsx` mentioned in earlier versions of this doc was removed — `src/main.tsx` only ever imported `./components/App`.)

### Level-authoring hotkeys
`G` grid, `Shift+G` grid spacing (1 / 0.5 / 0.25), `H` authoring mode (HUD with mouse→world coords, strong platform outlines, dimmed player/particles, snap marker), `P` copy a platform JSON snippet at the snapped cursor (authoring mode only). State lives in `GameCanvas.tsx` refs; coordinate math in `src/lib/authoring.ts`; drawing in `Renderer.drawAuthoringOverlay`. `K` cull debug (visible-rect culling is render-only; `src/lib/culling.ts`, shrunken rect + drawn/total counters). Existing keys: `R` restart (reload the JSON from the spawn, forgetting the saved checkpoint), `C` character, `E` ability, `1-9` level switch, `Esc` pause.

### Level format (`public/levels/*.json`)
Full schema: [`docs/architecture/level-format.md`](./docs/architecture/level-format.md)

```json
{
  "spawn": { "x": 0.0, "y": -1.0 },
  "bounds": { "min": { "x": -10.0, "y": -10.0 }, "max": { "x": 20.0, "y": 10.0 } },
  "platforms": [ { "position": { "x": 5.0, "y": -2.0 }, "size": { "x": 110.0, "y": 0.2 } } ],
  "goals":     [ { "position": { "x": 16.0, "y": 2.0 }, "size": { "x": 1.0, "y": 1.0 } } ]
}
```
Levels are fetched at runtime from `/levels/<name>.json` and passed as a plain JS object to `Game::loadLevel` via embind.
Optional `hazards`, `payload` and `terminals` (see the schema doc; `public/levels/courier-1.json` uses all three). Platforms take optional `oneWay: true` and `patrol: { x0, y0, x1, y1, speed }` (a moving platform), and optional `launchers: [{ position, size, velocity }]` set the player's velocity on entry; `public/levels/courier-2.json` needs all three. A payload makes the goals require carrying it; levels without one complete on touch as before. Optional `checkpoints` (same shape as goals) set the respawn point. A manifest entry's optional `next` is the complete screen's target (no `next`, or an unknown id: the route ends, no wrap); progress (finished levels, the active checkpoint per level) lives in `localStorage`.
Optional `killY` (world y) is the kill plane: a player wholly below it respawns; the default is 8 units under `bounds.min.y` (see Kill plane above).
An optional `"camera"` block supports per-level camera tuning: `followY`, `verticalDeadzone`, and `lookAheadY`.
Without a `"camera"` block, behavior remains backward-compatible and the camera only follows X.

### Coordinate system
World units are used throughout (not pixels). The viewport shows 10 world-units across the canvas's backing-store width, with the height following the canvas aspect ratio (no letterboxing). Positive Y is up. Player collision and camera positions come from WASM; the renderer applies a per-frame foot-anchor offset computed from spritesheet alpha to align sprites with collision boxes.

### Assets (`public/`)
- `wazzy_spritesheet.png` — 64×64 px frames. `animationMap` in `src/gl/renderer.ts` owns the row contract: 0=idle (2 frames), 1=run (4), 2=jump (1), 3=fall (1), 4=pound (1), 5=hover (1). The shipped sheet has only rows 0–2, so missing fall/pound/hover rows fall back to jump; adding those rows is a drop-in art change. Active ability plus character selects pound/hover from the snapshot; frame indices still come from the simulation, with no JavaScript animation timers. Bolts and Volts keep sharing the sheet with per-instance tint.
- `entities.png` — six 32×32 px courier sprites in one horizontal row: hazard, disabled hazard, payload, carried payload, terminal, used terminal. Fixed rectangles in the renderer feed the instanced batch; missing atlas art logs a warning and keeps the original solid textures.
- `platform.png` (512×512; a platform stretches the whole texture over its box; decor `uv` is in these pixels), `background.webp` (4096×720, lossy q90; the shader uses only its aspect) — textures drawn by the two shader programs. Their full-size masters (`art/source/`, not shipped, with `wazzy_spritesheet-2048.png`) are rebuilt into `public/` by `scripts/optimize_assets.py`. **Asset budget:** `npm run check:assets` (7 MiB total, 256 KiB per file unless listed by name in `scripts/check-asset-budget.mjs`, no `*_orig.*` or source formats in `public/`); put masters in `art/source/` and keep each SFX short (the old 47.6 s `jump.mp3`/`land.mp3` were 46.9 s of silence).
- `background-music.mp3`, `jump.mp3` (0.75 s), `land.mp3` (0.40 s), `ground_pound.mp3`, `hover.mp3`, `switch.mp3` — default music plus SFX loaded at init; music is selected on level load. The last three are synthesized by `scripts/gen_sfx.py` (numpy + ffmpeg; reproducible, edit the recipes and re-run).
- `wazzy.png` is *not* dead — `public/levels/demo-decor.json` references it via the `decor` array (see Known Issues below).

## Known Issues / Blockers (2026-09-07)

- **CI added (2026-11-19).** `.github/workflows/ci.yml` runs native sim tests (`npm run test:sim`, before emsdk is installed), release WASM build, lint, `tsc -b`, unit and e2e tests on push/PR to `main` (emsdk pinned to 6.0.13). Not yet confirmed green on GitHub — check the first PR run. em++ flags live in `cpp/emscripten-*.response` (see `cpp/README.md`).
- **This file had drifted.** As of this audit it hadn't been updated in ~78 days despite ongoing commits, and `AGENTS.md`'s "Known Issues" list had three already-fixed items still listed as open (a `Game.cpp` compile error, a duplicate `App.tsx`, a hardcoded SFTP credential in `deploy.py` — all fixed). Fixed here and in `AGENTS.md`; worth rechecking both periodically against the actual code.
- **`decor` / `backgroundLayers` level fields aren't documented above.** `public/levels/demo-decor.json` (listed in `public/levels/manifest.json`, selectable in the level dropdown) uses `"decor"` and `"backgroundLayers"` arrays, fully handled client-side by `extractDecorConfigs` / `extractBackgroundLayerConfigs` in `src/lib/levelData.ts` and drawn by `drawBackgroundLayer` in `src/gl/renderer.ts` — but the "Level format" section above only documents `spawn`/`bounds`/`platforms`/`goals`/`camera`. These fields never reach `Game::loadLevel` in C++; they're TS-only. `docs/plans/PLAN.md` §1 lists documenting this schema as a not-started roadmap item.
