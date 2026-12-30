import { describe, expect, it } from 'vitest';
import type { CoreLevel } from '../../src/lib/levelData';
import type { LevelManifestEntry } from '../../src/lib/levelManifest';
import { encodeReplay, levelHash, type Replay, type ReplayGame } from '../../src/game/replay';
import { importReplay, type ImportDeps } from '../../src/game/replayImport';

const level: CoreLevel = { spawn: { x: 0, y: 0 }, platforms: [{ position: { x: 0, y: -1 }, size: { x: 10, y: 0.2 } }] };
const entries: LevelManifestEntry[] = [{ id: 'test-1', file: 'test-1.json', name: 'First Steps' }, { id: 'other', file: 'other.json' }];

const replay = (over: Partial<Replay> = {}): Replay => ({
  simVersion: 1, levelId: 'test-1', levelHash: levelHash(level), checkpoint: null, runs: [{ bits: 2, length: 40 }, { bits: 0, length: 20 }], ...over,
});

/** A scratch game that finishes the level after `finishAt` ticks. */
const deps = (finishAt: number | null, loaded: CoreLevel | null = level): ImportDeps & { released: number; created: number } => {
  const state = { released: 0, created: 0 };
  return {
    levels: entries,
    loadLevel: async () => loaded,
    module: { HEAPU8: new Uint8Array(1024) },
    createGame: () => {
      state.created++;
      let ticks = 0;
      let done: ((r: { ticks: number; respawns: number; collected: number; collectibles: number }) => void) | null = null;
      const game: ReplayGame = {
        setLevelCompleteCallback: (cb) => { done = cb; },
        levelBuffer: () => 0,
        loadLevel: () => { ticks = 0; return true; },
        restoreCheckpoint: () => true,
        handleInput: () => undefined,
        update: () => { ticks++; if (ticks === finishAt) done?.({ ticks: ticks - 1, respawns: 0, collected: 1, collectibles: 1 }); },
      };
      return game;
    },
    release: () => { state.released++; },
    get released() { return state.released; },
    get created() { return state.created; },
  };
};

describe('importReplay', () => {
  it('plays the replay and reports what the simulation counted, cut at the finish', async () => {
    const d = deps(30);
    const outcome = await importReplay(encodeReplay(replay()), d);
    expect(outcome).toMatchObject({ ok: true, ticks: 29, levelName: 'First Steps' });
    if (!outcome.ok) return;
    expect(outcome.replay.runs).toEqual([{ bits: 2, length: 30 }]);
    expect(outcome.code).toBe(encodeReplay(outcome.replay));
    expect(d.created).toBe(1);
    expect(d.released).toBe(1);
  });

  it('refuses a replay that does not finish the level, and still releases the scratch game', async () => {
    const d = deps(null);
    const outcome = await importReplay(encodeReplay(replay()), d);
    expect(outcome).toEqual({ ok: false, error: expect.stringMatching(/does not finish/) });
    expect(d.released).toBe(1);
  });

  it('refuses text that is not a replay', async () => {
    expect(await importReplay('hello', deps(1))).toEqual({ ok: false, error: expect.stringMatching(/Not a replay code/) });
    expect(await importReplay('', deps(1))).toMatchObject({ ok: false });
  });

  it('refuses another level, a changed level, another version and a checkpoint start', async () => {
    expect(await importReplay(encodeReplay(replay({ levelId: 'gone' })), deps(1))).toEqual({ ok: false, error: expect.stringMatching(/no level "gone"/) });
    expect(await importReplay(encodeReplay(replay({ levelHash: 'f'.repeat(16) })), deps(1))).toEqual({ ok: false, error: expect.stringMatching(/changed/) });
    expect(await importReplay(encodeReplay(replay({ simVersion: 99 })), deps(1))).toEqual({ ok: false, error: expect.stringMatching(/version 99/) });
    expect(await importReplay(encodeReplay(replay({ checkpoint: 1 })), deps(1))).toEqual({ ok: false, error: expect.stringMatching(/checkpoint/) });
  });

  it('says so when the level cannot be loaded, without creating a game', async () => {
    const d = deps(1, null);
    expect(await importReplay(encodeReplay(replay()), d)).toEqual({ ok: false, error: expect.stringMatching(/Could not load/) });
    expect(d.created).toBe(0);
  });
});
