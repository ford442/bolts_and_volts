import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { levelHash } from '../../src/game/replay';
import { loadSimLevel } from '../../src/game/simLevel';
import { encodeLevel } from '../../src/lib/levelEncoder';
import type { Game, GameModule } from '../../src/wasm/loader';
import { levelCorpus, shippedLevels } from './levelCorpus';
import { loadNodeWasm, wasmBuilt } from './wasmHarness';

/**
 * One level, one blob, one hash, in both languages: whatever the normalizer lets through, C++ reads the blob TypeScript
 * wrote (and it accepts only the bytes it would write itself), and both name the level by the same hash.
 */
describe.skipIf(!wasmBuilt)('the level seam (real WASM)', () => {
  let module: GameModule;
  let game: Game;
  beforeAll(async () => {
    module = await loadNodeWasm();
    game = new module.Game();
  });
  afterAll(() => game?.delete());

  it('every level of the corpus loads, and Game.levelHash() is levelHash()', () => {
    const corpus = levelCorpus();
    expect(corpus.length).toBeGreaterThan(5000);
    const wrong = corpus.filter(({ level }) => !loadSimLevel(module, game, level) || game.levelHash() !== levelHash(level));
    expect(wrong.map(({ name }) => name)).toEqual([]);
  });

  it('refuses bytes that are not a level blob, and keeps the level it has', () => {
    const [{ level }] = shippedLevels();
    const blob = encodeLevel(level);
    expect(loadSimLevel(module, game, level)).toBe(true);
    const before = { level: game.levelHash(), state: game.stateHash() };
    const load = (bytes: Uint8Array): boolean => {
      const at = game.levelBuffer(bytes.length);
      module.HEAPU8.set(bytes, at);
      return game.loadLevel(at, bytes.length);
    };
    const newerFormat = blob.slice();
    newerFormat[4] ^= 0xff;
    for (const bad of [new Uint8Array(0), blob.slice(0, -4), new Uint8Array([...blob, 0, 0, 0, 0]), newerFormat, new Uint8Array(blob.length)]) {
      expect(load(bad)).toBe(false);
      expect({ level: game.levelHash(), state: game.stateHash() }).toEqual(before);
    }
    expect(game.loadLevel(0, -1)).toBe(false);
    expect(load(blob)).toBe(true);
  });
});
