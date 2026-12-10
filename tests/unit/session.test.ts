import { describe, expect, it } from 'vitest';
import { normalizeLevelManifest } from '../../src/lib/levelManifest';
import {
  LEGACY_PROGRESS_KEY_V1,
  PROGRESS_KEY,
  bestOf,
  browserStorage,
  clearProgress,
  completedCount,
  createLoadSequence,
  createPauseControl,
  emptyProgress,
  formatMissionTime,
  loadProgress,
  parseProgress,
  saveProgress,
  startingLevel,
  withCheckpoint,
  withCompleted,
  type ProgressStorage,
} from '../../src/game/session';

const memoryStorage = (initial?: string): ProgressStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>(initial === undefined ? [] : [[PROGRESS_KEY, initial]]);
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
};

const levels = normalizeLevelManifest({
  levels: [{ id: 'a', file: 'a.json' }, { id: 'b', file: 'b.json' }, { id: 'c', file: 'c.json' }],
});

describe('createPauseControl', () => {
  it('Escape toggles playing and paused', () => {
    const pause = createPauseControl();
    expect(pause.isPaused()).toBe(false);
    expect(pause.toggle()).toBe('paused');
    expect(pause.isPaused()).toBe(true);
    expect(pause.toggle()).toBe('playing');
    expect(pause.isPaused()).toBe(false);
  });

  it('level complete pauses, and Escape cannot lift it; a level load does', () => {
    const pause = createPauseControl();
    expect(pause.complete()).toBe('complete');
    expect(pause.isPaused()).toBe(true);
    expect(pause.toggle()).toBe('complete');
    expect(pause.isPaused()).toBe(true);
    expect(pause.resume()).toBe('playing');
    expect(pause.isPaused()).toBe(false);
  });

  it('pause() pauses only a game that is playing (a hidden tab, an open settings screen)', () => {
    const pause = createPauseControl();
    expect(pause.pause()).toBe('paused');
    expect(pause.pause()).toBe('paused');
    expect(pause.resume()).toBe('playing');
    pause.complete();
    expect(pause.pause()).toBe('complete');
    expect(pause.isPaused()).toBe(true);
  });

  it('finishing a level while paused moves to the complete screen', () => {
    const pause = createPauseControl();
    pause.toggle();
    expect(pause.complete()).toBe('complete');
  });
});

describe('progress storage', () => {
  it('round-trips completed levels and checkpoints', () => {
    const storage = memoryStorage();
    const progress = withCheckpoint(withCompleted(emptyProgress(), 'a'), 'b', 2);
    expect(saveProgress(storage, progress)).toBe(true);
    expect(loadProgress(storage)).toEqual({ completed: ['a'], checkpoints: { b: 2 }, bests: {} });
  });

  it('uses a namespaced key', () => {
    const storage = memoryStorage();
    saveProgress(storage, emptyProgress());
    expect([...storage.data.keys()]).toEqual([PROGRESS_KEY]);
    expect(PROGRESS_KEY).toMatch(/^bolts-and-volts:/);
  });

  it('reads nothing from another key, bad JSON or the wrong shape', () => {
    expect(loadProgress(null)).toEqual(emptyProgress());
    expect(loadProgress(memoryStorage())).toEqual(emptyProgress());
    expect(loadProgress(memoryStorage('{not json'))).toEqual(emptyProgress());
    expect(loadProgress(memoryStorage('[1,2]'))).toEqual(emptyProgress());
    expect(loadProgress(memoryStorage('"a"'))).toEqual(emptyProgress());
  });

  it('keeps only well-formed entries', () => {
    const raw = JSON.stringify({
      completed: ['a', 7, '', null, 'a', 'b'],
      checkpoints: { a: 1, b: -1, c: 1.5, d: '2', e: 0 },
      bests: {
        a: { ticks: 600, respawns: 1, collected: 2, collectibles: 3, extra: true },
        b: { ticks: -1, respawns: 0, collected: 0, collectibles: 0 },
        c: { ticks: 60, respawns: 0, collected: 0 },
        d: 'fast',
      },
    });
    expect(parseProgress(raw)).toEqual({
      completed: ['a', 'b'],
      checkpoints: { a: 1, e: 0 },
      bests: { a: { ticks: 600, respawns: 1, collected: 2, collectibles: 3 } },
    });
  });

  it('migrates a v1 value to the v2 key once, with no bests, and removes the old key', () => {
    const storage = memoryStorage();
    storage.data.set(LEGACY_PROGRESS_KEY_V1, JSON.stringify({ completed: ['a'], checkpoints: { b: 1 } }));
    expect(loadProgress(storage)).toEqual({ completed: ['a'], checkpoints: { b: 1 }, bests: {} });
    expect([...storage.data.keys()]).toEqual([PROGRESS_KEY]);
    expect(parseProgress(storage.data.get(PROGRESS_KEY) ?? null)).toEqual({ completed: ['a'], checkpoints: { b: 1 }, bests: {} });
    // A v2 value wins over a stray v1 one, which is left alone.
    storage.data.set(LEGACY_PROGRESS_KEY_V1, JSON.stringify({ completed: ['z'], checkpoints: {} }));
    expect(loadProgress(storage).completed).toEqual(['a']);
  });

  it('keeps the v1 key when the migrated value cannot be written', () => {
    const data = new Map([[LEGACY_PROGRESS_KEY_V1, JSON.stringify({ completed: ['a'], checkpoints: {} })]]);
    const readOnly: ProgressStorage = {
      getItem: (key) => data.get(key) ?? null,
      setItem: () => { throw new Error('quota'); },
      removeItem: (key) => { data.delete(key); },
    };
    expect(loadProgress(readOnly).completed).toEqual(['a']);
    expect(data.has(LEGACY_PROGRESS_KEY_V1)).toBe(true);
  });

  it('survives a storage that throws (blocked site data, full quota)', () => {
    const broken: ProgressStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    expect(loadProgress(broken)).toEqual(emptyProgress());
    expect(saveProgress(broken, emptyProgress())).toBe(false);
    expect(() => clearProgress(broken)).not.toThrow();
    expect(saveProgress(null, emptyProgress())).toBe(false);
  });

  it('clearProgress removes the key, and a v1 key too', () => {
    const storage = memoryStorage();
    saveProgress(storage, withCompleted(emptyProgress(), 'a'));
    storage.data.set(LEGACY_PROGRESS_KEY_V1, '{}');
    clearProgress(storage);
    expect(storage.data.size).toBe(0);
    expect(loadProgress(storage)).toEqual(emptyProgress());
  });

  it('browserStorage is null (not a throw) where localStorage is missing', () => {
    // Node has no localStorage global here.
    expect(browserStorage()).toBeNull();
  });
});

describe('progress updates', () => {
  it('completing a level marks it once and forgets its checkpoint', () => {
    let progress = withCheckpoint(emptyProgress(), 'a', 1);
    progress = withCheckpoint(progress, 'b', 0);
    const done = withCompleted(withCompleted(progress, 'a'), 'a');
    expect(done).toEqual({ completed: ['a'], checkpoints: { b: 0 }, bests: {} });
    expect(progress.checkpoints).toEqual({ a: 1, b: 0 });  // the input is not changed
  });

  it('a finished run is merged into the best, each field on its own', () => {
    const first = { ticks: 900, respawns: 0, collected: 1, collectibles: 3 };
    let progress = withCompleted(emptyProgress(), 'a', first);
    expect(progress.bests).toEqual({ a: first });
    progress = withCompleted(progress, 'a', { ticks: 600, respawns: 4, collected: 3, collectibles: 3 });
    expect(progress.bests.a).toEqual({ ticks: 600, respawns: 0, collected: 3, collectibles: 3 });
    expect(withCompleted(progress, 'a').bests).toBe(progress.bests); // no run: bests kept as they are
    expect(withCheckpoint(progress, 'b', 0).bests).toEqual(progress.bests);
    expect(bestOf(undefined, first)).toEqual(first);
    expect(bestOf(first, first)).not.toBe(first);
  });

  it('formats mission time as m:ss.cc', () => {
    expect(formatMissionTime(0)).toBe('0:00.00');
    expect(formatMissionTime(61)).toBe('0:01.02');
    expect(formatMissionTime(60 * 75 + 30)).toBe('1:15.50');
  });

  it('a checkpoint replaces the previous one for its level, and undefined forgets it', () => {
    let progress = withCheckpoint(emptyProgress(), 'a', 0);
    progress = withCheckpoint(progress, 'a', 2);
    expect(progress.checkpoints).toEqual({ a: 2 });
    expect(withCheckpoint(progress, 'a', undefined).checkpoints).toEqual({});
  });
});

describe('where to start', () => {
  it('starts at the first level that is not finished', () => {
    expect(startingLevel(levels, emptyProgress())?.id).toBe('a');
    expect(startingLevel(levels, withCompleted(emptyProgress(), 'a'))?.id).toBe('b');
    // Order is the manifest's, not the order they were finished in.
    expect(startingLevel(levels, withCompleted(withCompleted(emptyProgress(), 'b'), 'a'))?.id).toBe('c');
    expect(startingLevel(levels, withCompleted(emptyProgress(), 'b'))?.id).toBe('a');
  });

  it('starts at the first entry when everything is finished', () => {
    const all = ['a', 'b', 'c'].reduce((progress, id) => withCompleted(progress, id), emptyProgress());
    expect(startingLevel(levels, all)?.id).toBe('a');
  });

  it('ignores ids that are no longer in the manifest', () => {
    const progress = withCompleted(withCompleted(emptyProgress(), 'removed'), 'a');
    expect(startingLevel(levels, progress)?.id).toBe('b');
    expect(completedCount(levels, progress)).toBe(1);
  });

  it('has no starting level for an empty list', () => {
    expect(startingLevel([], emptyProgress())).toBeUndefined();
  });
});

describe('createLoadSequence', () => {
  it('treats only the latest load as current', () => {
    const loads = createLoadSequence();
    const first = loads.begin();
    expect(first()).toBe(true);
    const second = loads.begin();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
    const third = loads.begin();
    expect([first(), second(), third()]).toEqual([false, false, true]);
  });

  it('lets a slow earlier load see it was replaced, whatever order the loads finish in', async () => {
    const loads = createLoadSequence();
    const applied: string[] = [];
    const run = async (name: string, delayMs: number) => {
      const isCurrent = loads.begin();
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (!isCurrent()) return;
      applied.push(name);
    };
    await Promise.all([run('slow-first', 30), run('fast-second', 1)]);
    expect(applied).toEqual(['fast-second']);
  });
});
