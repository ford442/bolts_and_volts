import { describe, expect, it } from 'vitest';
import { encodeReplay, type Replay } from '../../src/game/replay';
import {
  REPLAYS_KEY, clearReplayStore, emptyReplayStore, ghostSource, loadReplayStore, parseReplayStore, saveReplayStore,
  withBestReplay, withGhostMode, withImportedReplay,
} from '../../src/game/replayStore';

const memoryStorage = () => {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
};

const replay = (over: Partial<Replay> = {}, length = 100): Replay => ({
  simVersion: 1, levelId: 'test-1', levelHash: '0123456789abcdef', checkpoint: null, runs: [{ bits: 2, length }], ...over,
});

describe('best replay', () => {
  it('stores the first full run, and replaces it only with a faster one', () => {
    let store = emptyReplayStore();
    const slow = replay({}, 300);
    const first = withBestReplay(store, encodeReplay(slow), slow, 299);
    expect(first.improved).toBe(true);
    store = first.store;
    expect(store.best['test-1']).toEqual({ code: encodeReplay(slow), ticks: 299 });

    const same = withBestReplay(store, encodeReplay(slow), slow, 299);
    expect(same.improved).toBe(false);
    expect(same.store).toBe(store);

    const fast = replay({}, 200);
    const faster = withBestReplay(store, encodeReplay(fast), fast, 199);
    expect(faster.improved).toBe(true);
    expect(faster.store.best['test-1'].ticks).toBe(199);
    expect(store.best['test-1'].ticks).toBe(299); // the argument is not changed
  });

  it('never keeps a run that resumed from a checkpoint', () => {
    const resumed = replay({ checkpoint: 0 }, 50);
    const result = withBestReplay(emptyReplayStore(), encodeReplay(resumed), resumed, 49);
    expect(result.improved).toBe(false);
    expect(result.store.best).toEqual({});
  });

  it('keeps one best per level', () => {
    const a = replay({}, 100);
    const b = replay({ levelId: 'courier-1' }, 500);
    let store = withBestReplay(emptyReplayStore(), encodeReplay(a), a, 99).store;
    store = withBestReplay(store, encodeReplay(b), b, 499).store;
    expect(Object.keys(store.best).sort()).toEqual(['courier-1', 'test-1']);
  });
});

describe('imported replay and ghost choice', () => {
  it('keeps the import per level and shows it as the ghost', () => {
    const r = replay({}, 120);
    const store = withImportedReplay(emptyReplayStore(), encodeReplay(r), r, 119);
    expect(store.imported['test-1']).toEqual({ code: encodeReplay(r), ticks: 119 });
    expect(store.ghost).toBe('imported');
    expect(ghostSource(store, 'test-1')?.ticks).toBe(119);
    expect(ghostSource(store, 'courier-1')).toBeNull();
  });
  it('picks the stored replay by mode', () => {
    const own = replay({}, 100);
    const theirs = replay({}, 80);
    let store = withBestReplay(emptyReplayStore(), encodeReplay(own), own, 99).store;
    store = withImportedReplay(store, encodeReplay(theirs), theirs, 79);
    expect(ghostSource(withGhostMode(store, 'best'), 'test-1')?.ticks).toBe(99);
    expect(ghostSource(withGhostMode(store, 'imported'), 'test-1')?.ticks).toBe(79);
    expect(ghostSource(withGhostMode(store, 'off'), 'test-1')).toBeNull();
    expect(emptyReplayStore().ghost).toBe('best');
  });
});

describe('storage', () => {
  it('round-trips through localStorage-like storage', () => {
    const storage = memoryStorage();
    const r = replay({}, 100);
    const store = withBestReplay(emptyReplayStore(), encodeReplay(r), r, 99).store;
    expect(saveReplayStore(storage, store)).toBe(true);
    expect(storage.data.has(REPLAYS_KEY)).toBe(true);
    expect(loadReplayStore(storage)).toEqual(store);
    clearReplayStore(storage);
    expect(loadReplayStore(storage)).toEqual(emptyReplayStore());
  });
  it('drops entries that do not decode, name another level, or are not full runs', () => {
    const good = replay({}, 100);
    const resumed = replay({ checkpoint: 1 }, 100);
    const parsed = parseReplayStore(JSON.stringify({
      best: {
        'test-1': { code: encodeReplay(good), ticks: 5000 },
        'courier-1': { code: encodeReplay(good), ticks: 1 },
        'courier-2': { code: encodeReplay(replay({ levelId: 'courier-2', checkpoint: 1 })), ticks: 1 },
        'courier-3': { code: 'bv1.garbage', ticks: 1 },
        'courier-4': 'nope',
      },
      imported: { 'test-1': { code: encodeReplay(resumed), ticks: 5 } },
      ghost: 'sideways',
    }));
    expect(Object.keys(parsed.best)).toEqual(['test-1']);
    expect(parsed.best['test-1'].ticks).toBe(100); // a time longer than the replay itself is not believed
    expect(parsed.imported).toEqual({});
    expect(parsed.ghost).toBe('best');
  });
  it('falls back to empty for unreadable or blocked storage', () => {
    expect(parseReplayStore(null)).toEqual(emptyReplayStore());
    expect(parseReplayStore('{')).toEqual(emptyReplayStore());
    expect(parseReplayStore('[]')).toEqual(emptyReplayStore());
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); }, removeItem: () => { throw new Error('no'); } };
    expect(loadReplayStore(throwing)).toEqual(emptyReplayStore());
    expect(saveReplayStore(throwing, emptyReplayStore())).toBe(false);
    expect(() => clearReplayStore(throwing)).not.toThrow();
    expect(loadReplayStore(null)).toEqual(emptyReplayStore());
  });
});
