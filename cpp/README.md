# cpp/ build flags

`em++` response files (no comments allowed in them, so rationale lives here). The npm scripts call `em++`, not `emcc`: `emcc` only links the C++ runtime when it is handed `.cpp` inputs, and on emsdk 6.x that no longer happens (`undefined symbol: operator new`, `typeinfo for float`).

| File | Used by | Contents |
| --- | --- | --- |
| `emscripten-common.response` | all builds | sources, `-o src/wasm/main.js`, `-std=c++17 -Wall -Wextra -Werror`, embind, ES6 module factory `createWasmModule`, `ENVIRONMENT=web`, `FILESYSTEM=0`, the memory settings below, `DISABLE_EXCEPTION_CATCHING=1`, `EXPORTED_RUNTIME_METHODS=HEAPF32,HEAPU8` |
| `emscripten-release.response` | `npm run build:wasm` (and `npm run build`, CI) | `-O3 -flto -sASSERTIONS=0`, `--emit-tsd main.d.ts` |
| `emscripten-debug.response` | `npm run build:wasm:debug` (and `npm run dev`) | `-O1 -g -gsource-map -sASSERTIONS=2 -sSTACK_OVERFLOW_CHECK=2` |
| `emscripten-verifier.response` | `npm run build:wasm:verifier` (on top of common and release) | `-o build/verifier/simulation.mjs`, `ENVIRONMENT=web,worker,node` |

Run as `em++ @cpp/emscripten-common.response @cpp/emscripten-<variant>.response` from the repo root (the npm scripts do this via `scripts/with-emsdk.sh`).

## The verifier build

`npm run build:wasm:verifier` writes `build/verifier/simulation.mjs` and `simulation.wasm`: the simulation for anything that is not the game's page, such as a server or an edge function that checks a run. The `.wasm` is byte for byte the one the game ships (`tests/unit/verifier.test.ts` compares them), so what it measures is what was played; only the JavaScript glue differs, by loading in Node, Deno and Web Workers too, with no `instantiateWasm` and no options. It is not committed and never goes into `dist/`: the game keeps `ENVIRONMENT=web`, whose glue is smaller.

```js
import createWasmModule from './simulation.mjs';
const module = await createWasmModule();
const game = new module.Game();
const address = game.levelBuffer(level.length); // a level blob, docs/architecture/level-blob.md
module.HEAPU8.set(level, address);
if (!game.loadLevel(address, level.length)) throw new Error('not a level');
// then handleInput(keys) and update(1 / 60) per tick of the replay, and getResults()
```

The unit tests run the simulation through this build (`tests/unit/wasmHarness.ts`) and skip those cases when it is not there; `tests/e2e-real/verifier.spec.ts` loads it in a Web Worker. Deno was tried by hand (`deno run --allow-read`, 2.9.10); no test covers it.

## Generated TypeScript

- **`src/wasm/main.d.ts`** is written by `--emit-tsd` (the path is relative to the `-o` file's folder) on every release build, from the `EMSCRIPTEN_BINDINGS` block in `main.cpp`. It is committed, so `tsc` and the e2e tests need no emsdk, and CI fails when a release build changes it (`git diff --exit-code`). Only the release build emits it: the debug build's `-sSTACK_OVERFLOW_CHECK=2` adds a `___set_stack_limits` export. `emscripten::val` parameters are typed with `EMSCRIPTEN_DECLARE_VAL_TYPE` + `register_type` (callbacks get their real signatures). After changing the bindings, run `npm run build:wasm` and commit the new `main.d.ts`.
- **`FrameLayout.hpp`** (and `src/game/frameLayout.ts`) come from the one spec in `scripts/gen-frame-layout.mjs`: edit it, run `node scripts/gen-frame-layout.mjs`. A unit test fails while either file is stale.
- `--emit-tsd` runs an instrumented copy of the module in node, and its JS lands in `.emscripten_cache/js_output/` (ignored by git and ESLint).

## Toolchain pin

**emsdk 6.0.13** (`em++ --version`), in two places that must change together: `version:` of `mymindstorm/setup-emsdk` in `.github/workflows/ci.yml`, and this line. Checked with this version: release and debug builds link clean under `-Werror`, `npm run test:sim` passes, and a scripted trace (walk, jump with cut, ground pound, switch to Volts, hover; 584 ticks, player and camera positions compared as float bits) is bit-identical between the native `Simulation` and the wasm `Game`, for both the release (`-O3 -flto`) and debug builds.

A compiler bump can change wasm float codegen even when the C++ is unchanged. CI checks it on every build: the golden state-hash traces (`tests/replays/<id>.trace`, `stateHash` every 60 ticks along each golden replay, written by the native build) must be reproduced by the WASM `Game` in `tests/unit/goldenReplays.test.ts`, which covers every state field, not one hand-run trace. When bumping: rebuild, run `npm run test:sim` and `npm test`. `tests/native` (`-ffp-contract=off`) is the determinism gate either way.

## Memory contract

Written out in `emscripten-common.response` instead of inherited from emcc defaults (which would be a 2 GB ceiling under `ALLOW_MEMORY_GROWTH`):

| Flag | Value | Why |
| --- | --- | --- |
| `-sINITIAL_MEMORY` | 16777216 (16 MB) | what the build already used |
| `-sMAXIMUM_MEMORY` | 67108864 (64 MB) | far above the player, platforms, particles and a snapshot; a leak in the frame buffer or particle list fails at 64 MB instead of growing toward 2 GB. Raise it deliberately when large levels or instanced buffers need it |
| `-sSTACK_SIZE` | 65536 (64 KB) | the emcc default, now explicit |
| `-sALLOW_MEMORY_GROWTH=1` | | stays on; `src/game/snapshot.ts` re-wraps the heap view every frame because growth detaches the old buffer |

The built module reports 256 pages initial, 1024 pages maximum.

## Other flags and decisions

- `-Werror` (with `-Wall -Wextra`) matches `scripts/test-sim.sh`, so a warning fails the wasm build the same way it fails the native one.
- `-flto` is release only. The link takes seconds; CI's job timeout is 20 minutes.
- `-sSTACK_OVERFLOW_CHECK=2` is debug only, next to `ASSERTIONS=2`. `SAFE_HEAP` is deliberately not in `npm run dev`: it is too slow for the inner loop. If wanted, add a separate script.
- Staying off, on purpose: SIMD, pthreads / `SHARED_MEMORY` (no cross-origin isolation needed to host the game), exceptions (`DISABLE_EXCEPTION_CATCHING=1`; nothing in `cpp/src` throws and JSON stays in TypeScript, so revisit only if that changes) and the filesystem (`FILESYSTEM=0`).
- All JS calls go through embind, so `ccall`/`cwrap` and `_malloc`/`_free` are not exported. If a future zero-copy snapshot needs `_malloc`, export only that.
- `-sSTRICT=1` was trialed on 6.0.13 and not adopted: on top of these files the link fails (`entry symbol not defined: main`; the module has no `main`), so it is not a free repeat of settings already made here. Revisit only with a reason to take on that extra flag work.
- New `.cpp` files must be added to `emscripten-common.response` (currently `main.cpp`, `Game.cpp`, and in `sim/`: `Simulation.cpp`, `Collision.cpp`, `Movers.cpp`, `Triggers.cpp`, `Courier.cpp`, `Cats.cpp`, `PlatformGrid.cpp`, `SimState.cpp`, `LevelReader.cpp`) and, if the sim uses them, to `cpp/sim-sources.txt` (`npm run check:sources`).

## Native simulation tests

`cpp/src/sim/` has no emscripten include, so `npm run test:sim` (`scripts/test-sim.sh`) compiles it with the host compiler together with `tests/native/sim_tests.cpp` (doctest, vendored under `tests/native/third_party/doctest/`) into `build/native/sim_tests`. Flags: `-std=c++17 -O1 -Wall -Wextra -Werror -ffp-contract=off`. The last one keeps the host from fusing multiply-adds, which wasm never does, so native runs reproduce browser positions exactly. `CXX=clang++` picks the compiler; extra arguments go to doctest (`npm run test:sim -- --test-case='*coyote*'`). doctest is never linked into the emscripten build.

## Fuzzing

Two functions read bytes that can come from anywhere: `decodeLevel` (a level) and `Simulation::restoreState` (a saved state). `npm run fuzz` (`scripts/fuzz.sh`) feeds both to libFuzzer under ASan and UBSan, 60 seconds each and side by side; `npm run fuzz -- 300` runs longer, `npm run fuzz -- 60 state` runs one. It needs `clang++` with its runtime (`libclang-rt-18-dev` on Ubuntu 24.04).

| Target (`tests/native/fuzz/`) | Input | What must hold |
| --- | --- | --- |
| `fuzz_level.cpp` | a level blob | a refusal leaves the output alone; an accepted blob encodes back to the same bytes, loads and plays for a second |
| `fuzz_state.cpp` | one byte that picks a shipped level, then a state (its header made right, unless the top bit is set) | a refusal changes nothing; an accepted state is captured again byte for byte and plays for a second |

The seeds are the shipped levels and states along the golden replays (`write_seeds.cpp`). What a run finds stays in `build/fuzz/<target>/corpus` for the next one. CI runs it for 60 seconds as an advisory step and uploads the crashes.

A crash is a file in `build/fuzz/<target>/`. Run it again with `build/fuzz/fuzz_<target> <file>`, shrink it with `-minimize_crash=1 -runs=100000 <file>`, fix the bug, and add the case to `level_tests.cpp` or `state_tests.cpp`, so that `npm run test:sim` keeps it. GCC's UBSan does not check float to int conversions, so for one of those test what the simulation does, not only that it runs.
