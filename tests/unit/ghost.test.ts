import { describe, expect, it } from 'vitest';
import type { CoreLevel } from '../../src/lib/levelData';
import type { GameModule } from '../../src/wasm/loader';
import { Ghost } from '../../src/game/ghost';
import { inputToBits, type Replay } from '../../src/game/replay';
import { FRAME } from '../../src/game/snapshot';

const level: CoreLevel = { spawn: { x: 0, y: 0 }, platforms: [] };
const replay = (over: Partial<Replay> = {}): Replay => ({
  simVersion: 1, levelId: 'a', levelHash: '0'.repeat(16), checkpoint: null, runs: [{ bits: 2, length: 2 }, { bits: 4, length: 1 }], ...over,
});

const fakeModule = (accepts = true) => {
  const log: string[] = [];
  const heap = new Float32Array(FRAME.HEADER_SIZE);
  const game = {
    levelBuffer: () => 0,
    loadLevel: () => { log.push('load'); return accepts; },
    handleInput: (input: Parameters<typeof inputToBits>[0]) => log.push(`input ${inputToBits(input)}`),
    update: () => log.push('update'),
    captureFrame: () => { log.push('capture'); return FRAME.HEADER_SIZE; },
    framePtr: () => 0,
    delete: () => log.push('delete'),
  };
  const module = { HEAPF32: heap, HEAPU8: new Uint8Array(1024), Game: function Game() { return game; } } as unknown as GameModule;
  return { module, log };
};

describe('Ghost', () => {
  it('is idle until started: nothing to tick or draw', () => {
    const { module, log } = fakeModule();
    const ghost = new Ghost(module);
    ghost.tick();
    expect(ghost.capture()).toBeNull();
    expect(ghost.active).toBe(false);
    expect(log).toEqual([]);
  });

  it('loads the level and plays one replay tick per tick() until the keys run out, then stands still', () => {
    const { module, log } = fakeModule();
    const ghost = new Ghost(module);
    expect(ghost.start(level, replay())).toBe(true);
    for (let i = 0; i < 5; i++) ghost.tick();
    expect(log.filter((entry) => entry !== 'capture')).toEqual(['load', 'input 2', 'update', 'input 2', 'update', 'input 4', 'update']);
    // Nothing left to play: nothing to interpolate from.
    expect(ghost.previous()).toBeNull();
    expect(ghost.active).toBe(true);
  });

  it('captures its own frame when asked, only while racing', () => {
    const { module, log } = fakeModule();
    const ghost = new Ghost(module);
    ghost.start(level, replay());
    const frame = ghost.capture();
    expect(frame).not.toBeNull();
    expect(log).toContain('capture');
    ghost.stop();
    expect(ghost.capture()).toBeNull();
    expect(ghost.active).toBe(false);
  });

  it('restarts from the first tick on a new start', () => {
    const { module, log } = fakeModule();
    const ghost = new Ghost(module);
    ghost.start(level, replay());
    ghost.tick();
    log.length = 0;
    ghost.start(level, replay());
    ghost.tick();
    expect(log).toEqual(['load', 'capture', 'input 2', 'update']);
    expect(ghost.previous()).not.toBeNull();
  });

  it('will not race a replay that resumed from a checkpoint (it has no shared clock)', () => {
    const { module, log } = fakeModule();
    const ghost = new Ghost(module);
    expect(ghost.start(level, replay({ checkpoint: 0 }))).toBe(false);
    expect(ghost.active).toBe(false);
    expect(log).toEqual([]);
  });

  it('will not race on a level the simulation refuses', () => {
    const { module } = fakeModule(false);
    const ghost = new Ghost(module);
    expect(ghost.start(level, replay())).toBe(false);
    expect(ghost.active).toBe(false);
  });

  it('releases the second game on dispose', () => {
    const { module, log } = fakeModule();
    const ghost = new Ghost(module);
    ghost.start(level, replay());
    ghost.dispose();
    expect(log).toContain('delete');
    expect(ghost.active).toBe(false);
  });
});
