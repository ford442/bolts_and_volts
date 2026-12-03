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
- [PR template](./pr_description.md)

## Build and verification

Node and npm are required. WASM builds also need Emscripten; see
[`cpp/README.md`](./cpp/README.md) for the toolchain pin and setup.

```bash
npm install
npm run dev                 # debug WASM build, then Vite
npm run build:wasm          # release WASM into src/wasm/main.js + main.wasm
npm run build:wasm:debug
npm run build               # release WASM, TypeScript, Vite
npm run lint                # zero warnings
npm run test                # Vitest
npm run test:sim            # native C++ simulation; host compiler only
npm run check:assets        # size budget for public/ (scripts/check-asset-budget.mjs)
npm run test:e2e            # Playwright; requires generated WASM glue
npm run test:all            # native, unit and e2e; same glue prerequisite
npm run preview
```

On a clean checkout, run `npm run build:wasm` before `test:e2e` or `test:all`:
Vite must resolve the generated `src/wasm/main.js` even though Playwright
stubs the WASM module in the browser. Generating it requires Emscripten.

CI runs native tests, the release WASM build, lint, TypeScript checks, unit
tests and Playwright. Run the tests relevant to a change; test movement,
collision and abilities in `tests/native/sim_tests.cpp`. Binding changes need
a full WASM build and an input-to-render round-trip check in addition to
native tests, since the e2e suite stubs WASM.

## Architecture and contracts

- `cpp/src/sim/Simulation.*` owns deterministic gameplay, including physics,
  collision, abilities, camera and level state; it has no Emscripten dependency.
  `Game.*` adapts level data and sim events to WASM, callbacks and cosmetic
  particles. `main.cpp` contains the embind exports.
- Mirror changes to bindings and exposed types in `src/wasm/loader.ts`. The
  loader imports the `createWasmModule` ES module factory. Release the `Game`
  instance with `delete()` during cleanup.
- `captureFrame()` packs dynamic state into a float buffer; `FrameLayout` in
  `cpp/src/Types.hpp` and `FRAME` in `src/game/snapshot.ts` must stay in sync.
  Re-wrap the `HEAPF32` view each frame because WASM memory can grow. Static
  level geometry crosses once; the loop applies moving-platform updates by
  platform index.
- `src/game/loop.ts` runs fixed 1/60-second simulation steps (at most four per
  frame), then reads and draws one snapshot. `GameCanvas.tsx` owns setup,
  controls and UI transitions; do not put per-frame values in React state.
- `src/gl/renderer.ts` uses WebGL2 and `SpriteBatch` to draw in paint order;
  do not reorder texture runs because blending matters. The canvas backing
  store follows its CSS box and capped device pixel ratio. The viewport is 10
  world units wide; world coordinates are Y-up and object positions are box
  centers. Context restoration rebuilds GL resources and textures.
- The spritesheet uses 64×64 frames. The renderer computes foot anchors from
  alpha and maps simulation states to sprite rows; coordinate art, animation
  map and C++ state changes. Missing fall/pound/hover rows fall back to jump.
- `AudioManager` owns Web Audio playback; C++ events request named SFX through
  `setSoundCallback`. Register callbacks before gameplay and avoid throwing
  from them. Music is managed on the TypeScript side and audio is unlocked by
  user interaction.
- Levels are content in `public/levels/` and the manifest, not hardcoded
  geometry. `normalizeLevelData` separates C++ gameplay data from renderer-only
  decor/background data; validation reports skipped/defaulted fields.
  `public/wazzy.png` is used by `demo-decor.json`.

## Conventions and workflows

- TypeScript is strict; use ES modules and `?raw` for GLSL. Components are
  functional React components. Styling uses component style objects and global
  theme variables in `src/index.css`.
- Keep gameplay rules in the simulation, bridge code in `Game`, and rendering
  in TypeScript. When extending the level schema, update the normalizer,
  validator, C++ parser where appropriate, tests and the schema reference.
- Authoring/debug controls: `G` grid, `Shift+G` spacing, `H` authoring mode,
  `P` copy a snapped platform snippet, and `K` culling debug. `R` restarts,
  `C` switches character, `E` uses an ability, `1`–`9` select levels, and
  `Escape` pauses. One-shot hotkeys take plain presses only (no Ctrl/Meta/Alt,
  no auto-repeat: `isPlainPress`), and Space/arrows are always the game's:
  `KeyboardInput` cancels their browser default, whatever has focus.
- Deployment is handled by `deploy.py` after `npm run build`; inspect its
  current configuration before use. Never add or disclose credentials.
