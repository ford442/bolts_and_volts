# Bolts & Volts — Agent Guide

This is the shared source of project guidance for AI agents. Tool-specific entry
points and the [AI guide index](./docs/ai/README.md) link here; if another guide
conflicts, check the code and this guide first. The public name is **Bolts &
Volts** (`bolts-and-volts` in npm); WASM-Venture is a historical codename.

## Documentation

- [Repository README](./README.md) and [docs hub](./docs/README.md)
- [Level and manifest format](./docs/architecture/level-format.md)
- [Architecture notes](./docs/architecture/README.md)
- [Roadmap](./docs/plans/PLAN.md) and [changelog](./CHANGELOG.md)
- Tool entry points: [Claude](./CLAUDE.md), [Grok](./grok.md), and
  [Copilot](./.github/copilot-instructions.md)
- [PR template](./.github/pull_request_template.md)

## Build and verification

Node and npm are required. WASM builds also need Emscripten; see
[`cpp/README.md`](./cpp/README.md) for the toolchain pin and setup.

```bash
npm install
npm run dev                 # debug WASM build, then Vite
npm run build:wasm          # release WASM into src/wasm/main.js + main.wasm
npm run build:wasm:debug
npm run build:wasm:verifier # the same .wasm for Node, Deno and workers (build/verifier/)
npm run build               # release WASM, TypeScript, Vite
npm run lint                # zero warnings
npm run test                # Vitest
npm run test:sim            # native C++ simulation; host compiler only
npm run fuzz                # libFuzzer on the level and state readers; needs clang++
npm run check:assets        # size budget for public/ (scripts/check-asset-budget.mjs)
npm run check:docs          # relative links in *.md (scripts/check-doc-links.mjs)
npm run test:e2e            # Playwright; requires generated WASM glue
npm run test:all            # native, unit and e2e; same glue prerequisite
npm run preview
```

On a clean checkout, run `npm run build:wasm` before `test:e2e` or `test:all`:
Vite must resolve the generated `src/wasm/main.js` even though Playwright
stubs the WASM module in the browser. Generating it requires Emscripten.
`tests/unit/levelSolutions.test.ts` replays scripted solutions of the courier
levels against the real module in Node and skips when it is not built, so run
`npm run build:wasm:verifier` first when a level or the sim changes.

CI runs native tests, the release WASM build, lint, TypeScript checks, unit
tests and Playwright. Run the tests relevant to a change; test movement,
collision and abilities in `tests/native/sim_tests.cpp`. Binding changes need
a full WASM build and an input-to-render round-trip check in addition to
native tests, since the e2e suite stubs WASM.

## Architecture and contracts

- `cpp/src/sim/Simulation.hpp` owns deterministic gameplay, including physics,
  collision, abilities, camera and level state; it has no Emscripten dependency.
  It is implemented by concern in `Simulation.cpp`, `Collision.cpp`,
  `Movers.cpp`, `Triggers.cpp`, `Courier.cpp` and `Cats.cpp`; once-per-entry
  triggers share `TriggerContacts.hpp`. Each body is a `Dog` (one, or two on a
  level with `partner`; the swap key then swaps which one is driven). World verbs
  (breakables, crates, plates and doors addressed by string id, space cats,
  collectibles, dialogue boxes, mission counters) live in the sim with native
  tests in `tests/native/verbs_tests.cpp`. `Game.*` adapts level blobs and sim
  events to WASM, callbacks and cosmetic particles, and `loadLevel` clears the
  previous level's events, particles and input edges. `main.cpp` contains the
  embind exports, only those the app calls.
- Every key the simulation reads is in `InputState` (`left`, `right`, `jump`,
  `abilityKey`, `swap`), so a run is its level plus one `InputState` per tick.
  Keep it that way: a new input goes into `InputState`, the replay input bits
  (`src/game/replay.ts`) and the golden replays, never into a side call on
  `Game`. On the TypeScript side every device is a source for the `Actions`
  layer (`src/game/actions.ts`): keyboard, gamepad (polled once per frame) and
  touch buttons; rebinding is stored in `localStorage` (`bindings.ts`).
- Replays (`src/game/replay.ts`, `docs/architecture/replays.md`): per-tick input
  bits with the level id, the level hash (of the level blob) and
  `SIM_VERSION` (`cpp/src/sim/SimVersion.hpp`). **Bump `SIM_VERSION` with any
  intended change that alters what a run does**, then `npm run record:replays`
  and read the diff. `npm run test:sim` plays the golden replays in
  `tests/replays/` natively, so each shipped level stays completable; after a
  level change run `npm run gen:replay-levels` first.
- A level crosses into C++ as a level blob (`docs/architecture/level-blob.md`):
  layout in `scripts/gen-level-blob.mjs` (run it after editing), written by
  `src/lib/levelEncoder.ts`, read by `cpp/src/sim/LevelReader.cpp`, which the
  game and the native tests share.
- Saved states (`SimState`: `captureState` / `restoreState` / `stateHash`,
  `src/game/simState.ts` on the TS side; `docs/architecture/replays.md`,
  "State") walk one list, `cpp/src/sim/StateFields.hpp`. **A new data member of
  `Simulation`, or of a struct it keeps, must be classified there** (state,
  index, fixed, derived or scratch); `tests/native/state_tests.cpp` fails
  otherwise. Changing the state part bumps `SIM_STATE_FORMAT` and needs
  `npm run record:replays` (the golden `.trace` files, which the WASM build must
  reproduce). A restore must clear the replay recorder.
- `src/wasm/main.d.ts` is generated by `--emit-tsd` on release builds; commit it
  with binding changes. `src/wasm/loader.ts` re-exports its types. The loader imports
  the `createWasmModule` ES module factory. Release the `Game` instance with
  `delete()` during cleanup.
- `captureFrame()` packs dynamic state into a float buffer; `FrameLayout.hpp`
  and `src/game/frameLayout.ts` are generated from
  `scripts/gen-frame-layout.mjs` (run it after editing; a test catches drift).
  Re-wrap the `HEAPF32` view each frame because WASM memory can grow. Static
  level geometry crosses once; the loop applies moving-platform updates by
  platform index.
- `src/game/loop.ts` runs fixed 1/60-second simulation steps (at most four per
  frame), then reads and draws one `Scene` snapshot. `game/runtime/` owns
  setup, teardown, controls and the session rules, `game/levelLoader.ts` level
  loading and `game/hotkeys.ts` the hotkey table; `GameCanvas.tsx` and
  `components/overlays/` are the view. Do not put per-frame values in React
  state.
- Layering of the shell: `game/runtime/` imports no React and reaches the
  browser only through `ports.ts` (`browserPorts.ts` is the real set, tests pass
  fakes). Pause, settings, playtest and level-complete rules change only through
  `sessionMachine.ts`. `components/useGameRuntime.ts` is a
  `useSyncExternalStore` adapter and holds no logic. No state or state-machine
  library.
- The level format is defined once in `src/lib/levelSchema.ts` (Valibot): the
  types, the lenient normalizer, the validator's messages and the generated
  `public/levels/level.schema.json` (`npm run gen:level-schema`) all come from it.
- `src/gl/renderer.ts` is a facade over `context.ts`, `programs.ts`,
  `textures.ts` (premultiplied `createImageBitmap` uploads into `texStorage2D`),
  `scene.ts` (composition) and `overlays.ts`. It draws in paint order with
  `SpriteBatch` and blends `ONE, ONE_MINUS_SRC_ALPHA`;
  do not reorder texture runs because blending matters. The canvas backing
  store follows its CSS box and capped device pixel ratio. The viewport is 10
  world units wide; world coordinates are Y-up and object positions are box
  centers. Context restoration rebuilds GL resources and textures.
- The spritesheet uses 64×64 frames. `src/gl/sprites.ts` holds per-frame foot
  offsets (`footPx`, checked against the PNG by an e2e test) and maps simulation
  states to sprite rows; coordinate art, animation
  map and C++ state changes. Missing fall/pound/hover rows fall back to jump.
- `AudioManager` owns Web Audio playback; C++ events request named SFX through
  `setSoundCallback`, and `public/audio/sfx.json` says which file, gain, pitch
  jitter and voice limit each name gets (a unit test keeps it in step with
  `Game.cpp`). Register callbacks before gameplay and avoid throwing
  from them. Music is managed on the TypeScript side and audio is unlocked by
  user interaction.
- Levels are content in `public/levels/` and the manifest, not hardcoded
  geometry. `normalizeLevelData` separates C++ gameplay data from renderer-only
  decor/background data; validation reports skipped/defaulted fields.
  `public/wazzy.png` is used by `demo-decor.json`.

## Conventions and workflows

- TypeScript is strict; use ES modules and `?raw` for GLSL. Components are
  functional React components. Styling lives in CSS files next to the components,
  with global theme variables in `src/index.css`.
- Keep gameplay rules in the simulation, bridge code in `Game`, and rendering
  in TypeScript. When extending the level schema, update the normalizer,
  validator, the level blob where the simulation reads it, tests and the schema
  reference.
- Authoring/debug controls: `G` grid, `Shift+G` spacing, `H` authoring mode,
  `P` copy a snapped platform snippet, and `K` culling debug. `R` restarts,
  `C` switches character (swaps dogs on a two-dog level), `E` uses an ability,
  `1`–`9` select levels, and `Escape` pauses. `R`, `C`, `E`, `Escape`, the
  arrows and Space are rebindable actions (Settings), also on a gamepad and the
  touch buttons. One-shot keys take plain presses only (no Ctrl/Meta/Alt, no
  auto-repeat: `isPlainPress`), and Space/arrows are always the game's:
  `KeyboardInput` cancels their browser default, whatever has focus.
- Level editor: `?edit` (or `?edit=<level id>`) opens the in-app editor, a lazy
  chunk (`src/editor/`) drawn through the game loop's `decorate` hook; levels
  also travel as `#level=bvl1.…` links (`src/lib/levelShare.ts`, strict limits,
  bundled images only). See `docs/architecture/level-editor.md`.
- The app is a PWA (`vite-plugin-pwa`, production build only): the service
  worker precaches `public/`, the WASM and the bundle, so keep the asset budget
  honest (`npm run check:assets`); a new version waits until the game is next
  opened.
- Deployment is handled by `deploy.py` after `npm run build`; inspect its
  current configuration before use. Never add or disclose credentials.
