# CLAUDE.md

Guidance for Claude Code (claude.ai/code) in this repository. This file is loaded into every session, so it holds the
rules and the pointers; the per-module reference lives in `docs/architecture/`.

## Documentation Map

- Docs hub: [`docs/README.md`](./docs/README.md) · AI index: [`docs/ai/README.md`](./docs/ai/README.md) · [`AGENTS.md`](./AGENTS.md) · [`grok.md`](./grok.md) · [Copilot guide](./.github/copilot-instructions.md)
- **C++ reference** (sim, tick order, entities, snapshot, native tests): [`docs/architecture/cpp-sim.md`](./docs/architecture/cpp-sim.md)
- **TypeScript/React reference** (loop, input, replays, renderer, runtime, editor, PWA): [`docs/architecture/ts-shell.md`](./docs/architecture/ts-shell.md)
- Authoring hotkeys, level format summary, coordinates, assets, known issues: [`docs/architecture/authoring-and-assets.md`](./docs/architecture/authoring-and-assets.md)
- Level format: [`level-format.md`](./docs/architecture/level-format.md) · as C++ reads it: [`level-blob.md`](./docs/architecture/level-blob.md) · editor and share links: [`level-editor.md`](./docs/architecture/level-editor.md) · replays: [`replays.md`](./docs/architecture/replays.md)
- Roadmap: [`docs/plans/PLAN.md`](./docs/plans/PLAN.md) · Changelog: [`CHANGELOG.md`](./CHANGELOG.md) · C++ build flags and the emsdk pin: [`cpp/README.md`](./cpp/README.md)

## Project Overview

Bolts & Volts is a browser-based 2D platformer: two robot dogs (Bolts pounds, Volts hovers). Game logic is C++ compiled to
WebAssembly with Emscripten; TypeScript/React bridges the module to a WebGL2 canvas.

## Commands

```bash
npm install
npm run dev               # debug WASM build once, then vite
npm run dev:wasm          # same, and rebuilds + reloads when cpp/** changes
npm run build:wasm        # release WASM only (also regenerates src/wasm/main.d.ts: commit it)
npm run build:wasm:verifier  # the same .wasm for Node, Deno and workers (build/verifier); the unit tests on the real sim need it
npm run build             # WASM + tsc + vite build
npm run lint && npm run typecheck && npm test
npm run test:sim          # native C++ sim tests (host g++/clang++, no emsdk, no browser)
npm run fuzz              # libFuzzer on the C++ that reads bytes (clang++; 60 s; cpp/README.md, "Fuzzing")
npm run test:e2e          # Playwright, stubbed WASM (fast lane)
npm run test:e2e:real     # Playwright, real WASM from `vite preview` (needs npm run build first); screenshot baselines in tests/e2e-real
npm run check:assets      # public/ size budget;  npm run check:bundle: dist/ JS+WASM budget (after build)
npm run check:docs        # relative links in *.md
npm run check:sources     # the two C++ source lists agree (cpp/sim-sources.txt vs the response file)
npm run gen:compile-commands  # compile_commands.json for clangd (emscripten headers included; git-ignored)
npm run gen:replay-levels / record:replays   # after a level change / an intended sim or state-layout change (tests/replays/README.md)
```

Any command that compiles WASM needs `em++` (emsdk 6.0.13): on `PATH`, or found by `scripts/with-emsdk.sh` via `$EMSDK`,
`$EMSDK_PATH`, `~/emsdk`, `/root/emsdk`. Node 22 (`.nvmrc`).

## Architecture in one screen

```
C++ sim (cpp/src/sim) → Game.cpp (embind) → src/wasm/main.js + main.wasm (+ generated main.d.ts)
  → src/game/loop.ts (rAF, fixed 1/60 step, one snapshot read per frame) → src/gl/* (WebGL2 only)
      ↑ started by src/game/runtime/* (session logic, no React) → src/components/* (React shell; no per-frame React state)
```

## Rules that are easy to break

**Layering and determinism**
- C++ owns physics, collision, abilities, camera, goals and the particle simulation. `src/gl` owns GL only. `loop.ts` does the
  per-frame work and never touches React state; per-frame HUD text goes to DOM refs.
- Session logic (boot, level lifecycle, pause and settings rules, progress, replays) lives in `src/game/runtime/`: no React
  imports, the outside world only through `ports.ts`, pause rules only in `sessionMachine.ts`. `useGameRuntime.ts` stays a
  thin adapter; a new rule gets a test in `tests/unit/sessionMachine.test.ts` or `gameRuntime.test.ts`. No state library.
- `cpp/src/sim` has **no emscripten include, no RNG, no JSON**: it takes an already-parsed `LevelSpec`. A run is the level plus one
  `InputState` per tick. `Game.cpp` is the embind adapter: gameplay rules belong in the sim, not there.
- The TS loop calls `Game::update` with exactly 1/60 s. Native tests build with `-ffp-contract=off` so they match wasm bit for bit.
- Any intended change to what a run does (tuning, collision, abilities, triggers, tick order, how a field or input is read) bumps
  `SIM_VERSION` (`cpp/src/sim/SimVersion.hpp`, mirrored by `REPLAY_SIM_VERSION` in `src/game/replay.ts`), then `npm run record:replays`.
  Add a native test case with any change to movement, collision or abilities.
- Collision order matters: both resolves walk candidates in ascending platform index, bit-identical to a full linear scan. Keep it.

**Seams kept by hand (and what checks them)**
- A new sim `.cpp` goes in `cpp/sim-sources.txt` **and** `cpp/emscripten-common.response` (`npm run check:sources` fails otherwise).
- Every data member of `Simulation`, and every field of the structs it keeps, is classified in `cpp/src/sim/StateFields.hpp`
  (state / index / fixed / derived / scratch): saved states (`SimState`) capture, restore and hash from that one list, and
  `tests/native/state_tests.cpp` fails on a member nobody classified. A change to the state part bumps `SIM_STATE_FORMAT`
  and needs `npm run record:replays` (the golden `.trace` files; the `.replay` files must not change).
- A level reaches C++ as a **level blob** ([`level-blob.md`](./docs/architecture/level-blob.md)): `LevelBlob.hpp` and `src/lib/levelBlob.ts`
  are generated from `scripts/gen-level-blob.mjs`; `src/lib/levelEncoder.ts` writes it, `cpp/src/sim/LevelReader.cpp` reads it.
  Its FNV-1a 64 is the one level hash, so a layout change stales every replay. `tests/native/level_tests.cpp` fails on a level
  field that does not reach the blob, `tests/unit/levelHash.test.ts` (needs the WASM) when the two languages disagree.
- `FrameLayout.hpp` (C++) and `src/game/frameLayout.ts` are generated from `scripts/gen-frame-layout.mjs`: edit the spec, run it
  (a unit test fails when stale). The snapshot excludes platforms, goals and launchers (TS draws what it passed to `loadLevel`).
  Re-wrap the heap view every frame (`viewFrame`): memory growth detaches the old buffer.
- `src/wasm/main.d.ts` is generated by the release build; commit it with any binding change (CI diffs it).
- The level format is defined once in `src/lib/levelSchema.ts` (Valibot); `public/levels/level.schema.json` is generated
  (`npm run gen:level-schema`). A new field goes in the schema, the `Core*` type if C++ reads it, and the level blob.
- `loadLevel` is a pure reset; a level edit that the sim can see changes `levelHash`, which stales replays and goldens.

**Rendering and assets**
- Every texture is premultiplied; blending is `ONE, ONE_MINUS_SRC_ALPHA`; both shaders output premultiplied colour.
- Fetch from `public/` through `assetUrl()` (never a root-absolute `/levels/...`): the build is served from `./` or `/bolts/`.
- Dog and entity sprites are data: change `art/source/atlas/`, run `npm run pack:atlas`, commit `public/atlas.{png,json}`.
- Asset budget (`npm run check:assets`): masters go in `art/source/`, not `public/`; keep each SFX short.

**Input**: one path for every device, the Actions layer (`src/game/actions.ts`); the fixed hotkeys are in `src/game/hotkeys.ts`.

## Tests, in the order CI runs them

Asset budget → doc links → source lists → native sim (plain, then ASan/UBSan) → release WASM → `main.d.ts` committed → verifier WASM
→ lint → typecheck → unit → stubbed e2e → production bundle → bundle budget → **real-WASM e2e** (`tests/e2e-real`: boots the
built module with no console errors, loads every manifest level, plays every golden replay through the real loop and requires
the recorded counts, a context loss/restore round trip, tick-0 screenshots per level on SwiftShader) → fuzzing and clang-tidy (advisory). The real-WASM lane drives the app
through `?e2e` (`src/game/e2eHook.ts`, `window.__bv`, starts frozen); update baselines on Linux with
`npm run test:e2e:real -- --update-snapshots` after an intended visual change.

## Level format (short)

`public/levels/*.json`: `spawn`, `bounds`, `platforms`, `goals` plus optional hazards, payload, terminals, launchers, doors,
crates, plates, cats, collectibles, dialogue, `partner`, checkpoints, `killY`, `camera`; `decor` / `backgroundLayers` are TS-only.
Full schema: [`level-format.md`](./docs/architecture/level-format.md); build levels in the editor (`?edit`).
Positive Y is up; world units, 10 across the canvas width.
