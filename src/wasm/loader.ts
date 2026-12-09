import type { CoreLevel } from '../lib/levelData';
import type { Game as GeneratedGame, MainModule } from './main';

// The module's types are generated: `--emit-tsd` writes ./main.d.ts from the EMSCRIPTEN_BINDINGS block in
// cpp/src/main.cpp on every WASM build (committed, so type-checking needs no emsdk; CI fails when it is stale). This file
// only narrows what the generator cannot know.

export type { InputState } from './main';

export interface Vec2 { x: number; y: number; }

export interface Platform { position: Vec2; size: Vec2; }

/**
 * The embind `Game`. `captureFrame()` packs this frame's render state and returns its length in floats; `framePtr()` is
 * its byte address in the heap, valid until the next `captureFrame`. `restoreCheckpoint(index)` re-applies a saved
 * checkpoint after `loadLevel` (false, and nothing changes, when the level has no such checkpoint). `loadLevel` takes
 * the normalized level (`normalizeLevelData`), which C++ reads without checking types again.
 */
export type Game = Omit<GeneratedGame, 'loadLevel'> & { loadLevel(level: CoreLevel): void };

/** `HEAPF32` is replaced by Emscripten when memory grows: read it fresh every frame, never cache it. */
export type GameModule = Omit<MainModule, 'Game'> & { Game: { new(): Game } };

/**
 * Load the Emscripten ES module (`-sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createWasmModule`). The dynamic
 * import keeps the glue + .wasm fetch on demand and lets Vite handle the .wasm sibling asset.
 */
export const loadWasmModule = async (): Promise<GameModule> => {
  const { default: createWasmModule } = await import('./main.js');
  return createWasmModule();
};
