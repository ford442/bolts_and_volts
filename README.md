# Bolts & Volts

**Two robot dogs. One very important delivery.**

Bolts & Volts are specialized **OLTS** (Omni-Language-Transfer-Service) units deployed on long-range space courier missions. They transport encrypted data, sensitive packages, and occasionally questionable cargo across dangerous routes.

Bolts handles heavy, armored transport.  
Volts handles high-tech logistics, holographics, and multi-format communication.

Same bark. Different payload. Choose your chaos.

## BOLTS & VOLTS

| Unit      | Full Name                                           | Specialization                     |
|-----------|-----------------------------------------------------|------------------------------------|
| **BOLTS**     | **B**ody-**O**perated **L**ogistics **T**ransfer **S**ervice     | Heavy armored transport, physical operations, and heavy lifting |
| **VOLTS**     | **V**ersatile **O**mni-**L**anguage **T**ransfer **S**ervice     | High-tech data handling, holographics, and multi-format communication |

Both units are part of the **OLTS** program — a fleet of specialized robot couriers designed for long-distance, high-stakes deliveries across space.

## Current Status

Playable. A route of levels from the first steps to a two-dog courier job, with a deterministic C++ simulation behind it:

- Both dogs, with their abilities, tag-team levels, hazards, doors, crates, space cats and collectibles
- Pause, checkpoints, saved progress and mission results
- In-app level editor (`?edit`) with share links
- Replays with a ghost of your best run
- Keyboard, gamepad and touch controls; installable and playable offline (PWA)

Art for many of the newer entities is still placeholder quads.

## Tone & Vibe

Silly, but with real danger and action. Expect sarcastic robot dialogue, over-the-top threats (including robotic space cats), and gameplay that supports both physical platforming and tech-based problem solving.

## Features (Current)

- Hybrid C++ / WebAssembly core
- WebGL2 rendering
- Platforming physics and collision
- Level loading from JSON
- Manifest-driven multi-map selection with in-game switching
- Particle effects
- Sound event hooks
- Keyboard, gamepad and touch controls, all rebindable (Settings)
- Replays: your best run per level races you as a ghost, and a run exports and imports as a short code (`docs/architecture/replays.md`)
- Installable and playable offline (PWA); on a phone the game fills the screen

> Full schema (all fields, defaults, examples): [`docs/architecture/level-format.md`](./docs/architecture/level-format.md)

## Level Background Layers

Levels can now define an optional `backgroundLayers` array for multi-depth parallax backgrounds:

```json
"backgroundLayers": [
  { "image": "./bg-sky.png", "scrollFactorX": 0.05, "scrollFactorY": 0.0, "scale": 1.0, "offsetY": 0.0 },
  { "image": "./bg-mountains.png", "scrollFactorX": 0.25, "scrollFactorY": 0.1, "scale": 1.2 }
]
```

Layers render in listed order (farthest first). If `backgroundLayers` is missing, the renderer keeps legacy behavior by using the single `./background.webp` layer with the existing parallax look.

## Level Decor (Non-Collision Visuals)

Levels can optionally include a `decor` array for visual-only props that do not affect collision or goals:

```json
"decor": [
  { "image": "./wazzy.png", "position": { "x": 6.0, "y": -1.0 }, "size": { "x": 1.2, "y": 1.2 }, "layer": "distant", "parallaxFactor": 0.3 },
  { "texture": "./platform.png", "position": { "x": 18.0, "y": 0.5 }, "uv": [0, 0, 64, 64], "layer": "foreground", "parallaxX": 1.05, "parallaxY": 1.0, "offsetY": 0.2 }
]
```

Supported layer values are `distant`, `mid`, and `foreground` (default: `mid`). You can also set `visual: false` on individual `platforms` entries to keep collision while hiding the textured platform sprite.

## Tech Stack

- **Core Logic**: C++ → WebAssembly (Emscripten)
- **Rendering**: Custom WebGL2
- **Frontend**: React + TypeScript + Vite
- **Physics**: Custom implementation in C++

## Getting Started

```bash
git clone https://github.com/ford442/bolts_and_volts.git
cd bolts_and_volts
npm install
npm run dev
```

## Testing Instructions

```bash
npm run test       # Vitest unit tests
npm run test:sim   # native C++ simulation tests, including the golden replay of every level (host compiler only)
npm run test:e2e   # Playwright smoke test with a stubbed WASM module
npm run lint
```

The smoke test can run without an Emscripten build because it stubs the WASM module at the network layer.

## Building the WASM module

Compiling C++ requires the [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html) (`emcc`). CI and `cpp/README.md` pin emsdk 6.0.13; the build runs `em++`. `emcc` must be on `PATH`, or set `EMSDK_PATH` to your emsdk checkout (default `/root/emsdk`) and `scripts/with-emsdk.sh` will source it.

| Script | Flags | Used by |
| --- | --- | --- |
| `npm run build:wasm:debug` | `-O1 -g -gsource-map -sASSERTIONS=2` | `npm run dev` |
| `npm run build:wasm` | `-O3 -sASSERTIONS=0` | `npm run build` |
| `npm run build:wasm:verifier` | the release flags, for Node, Deno and workers too (`build/verifier/`) | the unit tests |

Both share `cpp/emscripten-common.response`; see [`cpp/README.md`](./cpp/README.md) for the flag rationale. Output is `src/wasm/main.js` + `main.wasm` (gitignored).

CI (`.github/workflows/ci.yml`) runs the release WASM build, lint, `tsc -b`, unit tests and e2e tests on pushes and PRs to `main`.

## Current Focus

Game feel, level content and art. See the [roadmap](./docs/plans/PLAN.md).

## Story Direction (Early)

Bolts and Volts are deployed on distant space delivery missions. Their job is to get the payload where it needs to go while dealing with interference from robotic space cats and other hazards.

The tone sits somewhere between:

> "BARK BARK. Payload delivered. Please sign for dents."
>
> Actual danger and action when things go wrong.

More OLTS units with specialized roles may appear later.

## Project Structure

```text
bolts_and_volts/
├── cpp/src/           # C++ game systems
├── src/gl/            # WebGL2 rendering
├── src/components/    # React game UI
├── public/levels/     # JSON level data
└── public/            # Static assets
```
