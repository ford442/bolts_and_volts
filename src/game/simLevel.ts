import type { CoreLevel } from '../lib/levelData';
import { encodeLevel } from '../lib/levelEncoder';
import type { ByteHeap, Game } from '../wasm/loader';

/** What loading a level needs from a `Game`. */
export type LevelGame = Pick<Game, 'levelBuffer' | 'loadLevel'>;

/**
 * Hand a normalized level to the simulation: encoded as a level blob (docs/architecture/level-blob.md) and written into
 * the module's memory. A load is a pure reset. False, and nothing changed, when the module does not read this blob
 * format: it was built from other sources than this script.
 */
export const loadSimLevel = (module: ByteHeap, game: LevelGame, level: CoreLevel): boolean => {
  const blob = encodeLevel(level);
  const at = game.levelBuffer(blob.length);
  // levelBuffer may have grown memory: the HEAPU8 read here is the current one.
  module.HEAPU8.set(blob, at);
  return game.loadLevel(at, blob.length);
};
