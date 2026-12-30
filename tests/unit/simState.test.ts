import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INPUT_BIT, ReplayRecorder, bitsToInput, fnv1a64 } from '../../src/game/replay';
import { loadSimLevel } from '../../src/game/simLevel';
import { restoreSimState, saveSimState, type StateGame } from '../../src/game/simState';
import { createFrameState, readFrame, viewFrame } from '../../src/game/snapshot';
import { normalizeLevelData } from '../../src/lib/levelData';
import { normalizeLevelManifest } from '../../src/lib/levelManifest';
import type { ByteHeap, Game, GameModule } from '../../src/wasm/loader';
import { loadNodeWasm, readLevelFile, wasmBuilt } from './wasmHarness';

/**
 * Saved states (src/game/simState.ts over Game.saveState / loadState). The helper is checked against a fake; the
 * property itself runs on the real WASM module (CI builds it before the unit tests): on every shipped level, a state
 * saved at tick k and restored, into the same Game or into another one, runs on with the same stateHash() on every tick.
 * The native suite (tests/native/state_tests.cpp, `npm run test:sim`) runs the same property, plus the field-coverage
 * guard, under ASan and UBSan.
 */

const root = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const manifest = normalizeLevelManifest(JSON.parse(readFileSync(root('public/levels/manifest.json'), 'utf8')));
const coreLevel = (file: string) => normalizeLevelData(readLevelFile(file)).coreLevel;
const STEP = 1 / 60;
const HEADER_SIZE = 24;

/** tests/native/random_keys.hpp, bit for bit: the same LCG and the same key patterns for the same seed. */
const randomKeys = (seed: number, ticks: number): number[] => {
  let state = seed >>> 0;
  let bits = 0;
  let left = 0;
  const out: number[] = [];
  for (let i = 0; i < ticks; i++) {
    if (left-- <= 0) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const roll = state >>> 16;
      left = 3 + (roll % 25);
      bits = 0;
      if (roll & 1) bits |= INPUT_BIT.right;
      else if (roll & 2) bits |= INPUT_BIT.left;
      if (roll & 4) bits |= INPUT_BIT.jump;
      if (((roll >> 3) & 7) === 0) bits |= INPUT_BIT.ability;
      if (((roll >> 6) & 15) === 0) bits |= INPUT_BIT.swap;
    }
    out.push(bits);
  }
  return out;
};

const tick = (game: Game, bits: number): void => {
  game.handleInput(bitsToInput(bits));
  game.update(STEP);
};

describe('saveSimState / restoreSimState (fake module)', () => {
  const fake = () => {
    const heap: ByteHeap & { HEAPU8: Uint8Array } = { HEAPU8: new Uint8Array(64) };
    const loaded: number[][] = [];
    const game: StateGame = {
      saveState: () => {
        heap.HEAPU8.set([1, 2, 3], 8);
        return 3;
      },
      statePtr: () => 8,
      stateBuffer: (size) => {
        // Memory grows on this call: the helper must write into the new heap.
        heap.HEAPU8 = new Uint8Array(128);
        return 100 - size;
      },
      loadState: (at, size) => {
        loaded.push([...heap.HEAPU8.subarray(at, at + size)]);
        return heap.HEAPU8[at] !== 0;
      },
      stateHash: () => '0000000000000000',
    };
    return { heap, game, loaded };
  };

  it('copies the state out of the heap', () => {
    const { heap, game } = fake();
    const state = saveSimState(heap, game);
    expect([...state]).toEqual([1, 2, 3]);
    heap.HEAPU8.fill(0);
    expect([...state]).toEqual([1, 2, 3]);
  });

  it('writes into the heap stateBuffer returns, and clears the recorder only when the state was taken', () => {
    const { heap, game, loaded } = fake();
    const recorder = new ReplayRecorder();
    recorder.begin({ levelId: 'x', levelHash: '0123456789abcdef', checkpoint: null });
    recorder.push(1);

    expect(restoreSimState(heap, game, new Uint8Array([0, 9]), recorder)).toBe(false);
    expect(recorder.recording).toBe(true);
    expect(restoreSimState(heap, game, new Uint8Array([7, 8, 9]), recorder)).toBe(true);
    expect(loaded).toEqual([[0, 9], [7, 8, 9]]);
    expect(recorder.recording).toBe(false);
    expect(recorder.toReplay()).toBeNull();
    expect(restoreSimState(heap, game, new Uint8Array([7]), null)).toBe(true);
  });
});

describe.skipIf(!wasmBuilt)('saved states (real WASM)', () => {
  let module: GameModule;
  const games: Game[] = [];
  const newGame = (): Game => {
    const game = new module.Game();
    games.push(game);
    return game;
  };
  beforeAll(async () => {
    module = await loadNodeWasm();
  });
  afterAll(() => {
    while (games.length) games.pop()?.delete();
  });

  it('a state is its header and a body whose FNV-1a 64 is stateHash()', () => {
    const game = newGame();
    loadSimLevel(module, game, coreLevel(manifest[0].file));
    for (const bits of randomKeys(3, 120)) tick(game, bits);
    const state = saveSimState(module, game);
    const view = new DataView(state.buffer, state.byteOffset, state.byteLength);
    expect(view.getUint32(0, true)).toBe(0x74735642);  // "BVst"
    expect(view.getUint32(4, true)).toBe(1);           // SIM_STATE_FORMAT
    expect(view.getUint32(20, true)).toBe(state.length - HEADER_SIZE);
    expect(game.stateHash()).toMatch(/^[0-9a-f]{16}$/);
    expect(game.stateHash()).toBe(fnv1a64(state.subarray(HEADER_SIZE)).toString(16).padStart(16, '0'));
  });

  it.each(manifest.map((entry) => [entry.id, entry.file] as const))('%s: a restored Game runs on exactly like the original', (_id, file) => {
    const level = coreLevel(file);
    const TICKS = 900;
    const captureAt = [0, 1, 60, 333, 700, TICKS - 1];
    const keys = randomKeys(2024, TICKS);

    const original = newGame();
    loadSimLevel(module, original, level);
    const hashes = [original.stateHash()];
    const states = new Map<number, Uint8Array>();
    keys.forEach((bits, t) => {
      if (captureAt.includes(t)) states.set(t, saveSimState(module, original));
      tick(original, bits);
      hashes.push(original.stateHash());
    });

    // Another Game, worn on this level with other keys, and the original itself (now at the end of the run).
    const other = newGame();
    loadSimLevel(module, other, level);
    for (const bits of randomKeys(99, 400)) tick(other, bits);

    for (const k of captureAt) {
      for (const target of [original, other]) {
        const state = states.get(k)!;
        const recorder = new ReplayRecorder();
        recorder.begin({ levelId: 'x', levelHash: '0123456789abcdef', checkpoint: null });
        expect(restoreSimState(module, target, state, recorder)).toBe(true);
        expect(recorder.recording).toBe(false);
        expect(target.stateHash()).toBe(hashes[k]);
        expect(saveSimState(module, target)).toEqual(state);  // capture, restore, capture: a fixed point
        let diverged = -1;
        for (let t = k; t < TICKS && diverged < 0; t++) {
          tick(target, keys[t]);
          if (target.stateHash() !== hashes[t + 1]) diverged = t + 1;
        }
        expect(diverged, `restored at tick ${k}, diverges at tick ${diverged}`).toBe(-1);
      }
    }
  });

  it('refuses a state of another level, or a damaged one, and changes nothing', () => {
    const first = newGame();
    loadSimLevel(module, first, coreLevel(manifest[0].file));
    const second = newGame();
    loadSimLevel(module, second, coreLevel(manifest[1].file));
    for (const bits of randomKeys(8, 90)) tick(second, bits);
    const before = second.stateHash();

    expect(restoreSimState(module, second, saveSimState(module, first), null)).toBe(false);
    const own = saveSimState(module, second);
    expect(restoreSimState(module, second, own.subarray(0, own.length - 1), null)).toBe(false);
    expect(restoreSimState(module, second, new Uint8Array(0), null)).toBe(false);
    expect(second.stateHash()).toBe(before);
    expect(restoreSimState(module, second, own, null)).toBe(true);
  });

  it('a restore drops the particles of the timeline it leaves', () => {
    const game = newGame();
    loadSimLevel(module, game, coreLevel(manifest[0].file));
    const state = saveSimState(module, game);
    const frame = createFrameState();
    const particles = (): number => {
      const length = game.captureFrame();
      return readFrame(viewFrame(module.HEAPF32, game.framePtr(), length), frame).particles.length;
    };
    tick(game, 0);  // the first input after a load only records the held keys
    tick(game, INPUT_BIT.swap);  // a character switch: a burst of particles, wherever the dog is
    expect(particles()).toBeGreaterThan(0);
    expect(restoreSimState(module, game, state, null)).toBe(true);
    expect(particles()).toBe(0);
  });
});
