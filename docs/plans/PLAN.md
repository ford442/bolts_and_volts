# PLAN.md — Near-Term Roadmap

## Current Focus

1. Stabilize the map pipeline for rich levels (camera, backgrounds, decor, manifest-based level switching).
2. Improve playability and feedback loops so level iteration is fast.
3. Prepare the repository for multi-contributor development (linting, docs consistency, release hygiene).

## Roadmap

## 1) Map System Hardening

- ~~Expand level schema documentation (camera, backgroundLayers, decor, manifest).~~ Done: see the [level format reference](../architecture/level-format.md).
- ~~Add validation helpers for level JSON and clearer runtime warnings.~~ Done: `src/lib/levelValidator.ts` reports issues at load; `tests/unit/levelValidator.test.ts` covers shipped levels and diagnostics.
- Add optional per-level viewport settings and camera presets.
- ~~In-app level editor.~~ Done: `?edit` places, drags and resizes every entity on the live canvas with grid snap, an inspector, undo/redo, playtest in place, launcher arcs from the real simulation, file save/download, autosave and `#level=` share links ([level editor](../architecture/level-editor.md)).
- Tile maps: an optional tile layer imported from LDtk (or Tiled), merged into rectangles for collision at load and drawn from one atlas through the sprite batch, static geometry in its own GPU buffer. Not started.

## 2) Multiple Levels & Flow

- ~~Improve level-select UX (menu panel + keyboard shortcuts).~~ Done: the level selector and digit shortcuts are in `GameCanvas.tsx`.
- ~~Add level chaining semantics in manifest (explicit `next`).~~ Done: `src/game/session.ts` resolves the next entry without wrapping; `tests/e2e/session.spec.ts` covers the flow.
- ~~Support per-level music overrides from manifest.~~ Done: a manifest `music` URL replaces the looping track after successful loading, with separate music/SFX gains under the master slider.

## 3) Gameplay Polish

- Refine movement feel (acceleration, air control, coyote/buffer windows).
- Improve particle/audio timing and event coverage.
- Add optional debug overlays for culling, camera bounds, and triggers.

## 4) Performance & Scale

- ~~Add visible-rect culling across platforms/decor/particles.~~ Done (render-only; `K` debug view).
- ~~Physics broadphase for very large maps.~~ Done: a uniform grid over static platforms (`cpp/src/sim/PlatformGrid`), built at level load, resolving in the same order as the old linear scan. Platforms and goals no longer cross the wasm boundary per frame (uploaded once with `loadLevel`). Moving platforms are done too (a separate short list merged into each resolve by index, not in the grid), with one-way platforms and launchers (`public/levels/courier-2.json`).
- Profile rendering costs for large generated background art.

## 5) Deployment & Release Hygiene

- Keep build + lint as required pre-merge checks.
- Document deployment flow and credential-safe alternatives for the current `deploy.py`.
- Start a release checklist tied to `CHANGELOG.md`.

## 6) Testing Foundations

- ~~Add baseline automated checks (unit smoke + render/game-loop sanity).~~ Done: Vitest, native simulation and Playwright suites cover these paths.
- Add one or two deterministic level-load integration tests against the real WASM bridge (existing Playwright tests stub WASM).
- ~~Introduce CI wiring for lint + type-check + build.~~ Done: `.github/workflows/ci.yml` runs lint, type-check, release WASM build and tests; branch protection is separate.
