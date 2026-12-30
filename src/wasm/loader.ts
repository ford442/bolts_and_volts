import type { MainModule } from './main';

// The module's types are generated: `--emit-tsd` writes ./main.d.ts from the EMSCRIPTEN_BINDINGS block in
// cpp/src/main.cpp on every WASM build (committed, so type-checking needs no emsdk; CI fails when it is stale).
//
// `Game.captureFrame()` packs this frame's render state and returns its length in floats; `framePtr()` is its byte address
// in the heap, valid until the next `captureFrame`. `restoreCheckpoint(index)` re-applies a saved checkpoint after a load
// (false, and nothing changes, when the level has no such checkpoint). `levelBuffer` / `loadLevel` take a level blob: use
// them through src/game/simLevel.ts. `saveState` / `statePtr`, `stateBuffer` / `loadState` and `stateHash` save, restore
// and hash the simulation's state: use them through src/game/simState.ts.

export type { Game, InputState } from './main';

export interface Vec2 { x: number; y: number; }

export interface Platform { position: Vec2; size: Vec2; }

/** `HEAPF32` and `HEAPU8` are replaced by Emscripten when memory grows: read them fresh every time, never cache them. */
export type GameModule = MainModule;

/** Only the byte view of the heap, for passing levels and states in and out: read it after every call that may grow memory. */
export type ByteHeap = { readonly HEAPU8: Uint8Array };

/**
 * Load the Emscripten ES module (`-sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createWasmModule`). The dynamic
 * import keeps the glue + .wasm fetch on demand and lets Vite handle the .wasm sibling asset.
 */
export const loadWasmModule = async (): Promise<GameModule> => {
  const { default: createWasmModule } = await import('./main.js');
  return createWasmModule();
};
