import { describe, expect, it } from 'vitest';
import {
  decodeReplay, encodeReplay, fnv1a64, legacyLevelHash, levelHash, playReplay, resolveReplay, type LegacyReplay, type Replay,
} from '../../src/game/replay';
import { importReplay } from '../../src/game/replayImport';
import { emptyReplayStore, loadReplayStore, migrateStoredReplays, saveReplayStore, type ReplayStore } from '../../src/game/replayStore';
import type { CoreLevel } from '../../src/lib/levelData';
import { loadNodeWasm, wasmBuilt } from './wasmHarness';

/**
 * `bv1.` codes, which players have saved and shared, still work (docs/architecture/replays.md, "Older codes"). The code
 * and its level below are frozen copies of what the game wrote then (the golden run of courier-1), not today's files, so
 * these tests do not move with a level edit. Its hash was of the level's JSON text; today's is of the level blob.
 */
const CODE = 'bv1.AQljb3VyaWVyLTHSkLusgyKBMQAbgAiiG-ACEOACog7gG-IPxgfiCYADohLgAgiAA-IU4ALCAuACogqmCOIJgAPGAaIC4ATiAvOT0Ik';
const HASH_THEN = 'd290bbac83228131';
const level: CoreLevel = JSON.parse('{"bounds":{"max":{"x":31,"y":4},"min":{"x":-2,"y":-1.5}},"camera":{"followY":true,"lookAheadY":0.6,"verticalDeadzone":0.9},"goals":[{"position":{"x":30.5,"y":-1.4},"size":{"x":1.2,"y":1.2}}],"hazards":[{"patrol":{"speed":1.2,"x0":8,"x1":12},"position":{"x":10,"y":-2.55},"size":{"x":0.7,"y":0.5}},{"id":"laser-gate","position":{"x":20,"y":-1},"size":{"x":0.4,"y":3.6}},{"patrol":{"speed":1.6,"x0":23,"x1":27},"position":{"x":25,"y":-2.55},"size":{"x":0.7,"y":0.5}}],"payload":{"position":{"x":3,"y":-2.6},"size":{"x":0.4,"y":0.4}},"platforms":[{"position":{"x":14,"y":-3},"size":{"x":40,"y":0.4}},{"position":{"x":30.5,"y":-2.2},"size":{"x":3,"y":0.24}}],"spawn":{"x":-2,"y":-1.5},"terminals":[{"position":{"x":17,"y":-2.4},"size":{"x":0.6,"y":0.8},"target":"laser-gate"}]}');
const edited: CoreLevel = { ...level, killY: -9 };
const expected = { levelId: 'courier-1', level };

const decodeLegacy = (): LegacyReplay => {
  const decoded = decodeReplay(CODE);
  if (!decoded.ok || !('legacyLevelHash' in decoded.replay)) throw new Error('not a legacy replay');
  return decoded.replay;
};
const migrated = (): Replay => {
  const resolved = resolveReplay(decodeLegacy(), expected);
  if (!resolved.ok) throw new Error(resolved.error);
  return resolved.replay;
};

describe('bv1. codes', () => {
  it('the old hash of a level is what it was', () => {
    expect(legacyLevelHash(level)).toBe(HASH_THEN);
    expect(legacyLevelHash({ ...level, name: 'Any', description: 'words' })).toBe(HASH_THEN);
    // Sorted keys, no spaces, -0 kept, undefined dropped.
    const text = '{"platforms":[{"oneWay":true,"position":{"x":-0,"y":1.5},"size":{"x":2,"y":0.2}}]}';
    expect(legacyLevelHash({ platforms: [{ position: { x: -0, y: 1.5 }, size: { x: 2, y: 0.2 }, oneWay: true }], killY: undefined }))
      .toBe(fnv1a64(new TextEncoder().encode(text)).toString(16).padStart(16, '0'));
  });

  it('decode to a replay that knows its level only by the old hash', () => {
    const replay = decodeLegacy();
    expect(replay).toMatchObject({ simVersion: 1, levelId: 'courier-1', legacyLevelHash: HASH_THEN, checkpoint: null });
    expect(replay).not.toHaveProperty('levelHash');
  });

  it('become the same run with the new hash, once the level is at hand', () => {
    const replay = migrated();
    expect(replay).toEqual({ simVersion: 1, levelId: 'courier-1', levelHash: levelHash(level), checkpoint: null, runs: decodeLegacy().runs });
    const code = encodeReplay(replay);
    expect(code).toMatch(/^bv2\./);
    expect(decodeReplay(code)).toEqual({ ok: true, replay });
  });

  it('are refused for another level, a changed one, or another simulation version, as bv2. codes are', () => {
    expect(resolveReplay(decodeLegacy(), { ...expected, level: edited })).toEqual({ ok: false, error: expect.stringMatching(/has changed/) });
    expect(resolveReplay(decodeLegacy(), { ...expected, levelId: 'test-1' })).toEqual({ ok: false, error: expect.stringMatching(/not "test-1"/) });
    expect(resolveReplay(decodeLegacy(), { ...expected, simVersion: 2 })).toEqual({ ok: false, error: expect.stringMatching(/version 1/) });
    // A bv2. replay goes through the same checks, unchanged.
    expect(resolveReplay(migrated(), expected)).toEqual({ ok: true, replay: migrated() });
    expect(resolveReplay(migrated(), { ...expected, level: edited })).toEqual({ ok: false, error: expect.stringMatching(/has changed/) });
  });

  it('an old hash under the new prefix is not this level', () => {
    const relabelled = decodeReplay(CODE.replace('bv1.', 'bv2.'));
    if (!relabelled.ok) throw new Error(relabelled.error);
    expect(resolveReplay(relabelled.replay, expected)).toEqual({ ok: false, error: expect.stringMatching(/has changed/) });
  });
});

describe('stored bv1. runs', () => {
  const stored = (over: Partial<ReplayStore> = {}): ReplayStore => ({ ...emptyReplayStore(), best: { 'courier-1': { code: CODE, ticks: 882 } }, ...over });

  it('survive a load of the store, and are rewritten when their level is loaded', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
    saveReplayStore(storage, stored({ imported: { 'courier-1': { code: CODE, ticks: 882 } }, ghost: 'imported' }));
    const store = loadReplayStore(storage);
    expect(store.best['courier-1']).toEqual({ code: CODE, ticks: 882 });

    const after = migrateStoredReplays(store, 'courier-1', level);
    const entry = { code: encodeReplay(migrated()), ticks: 882 };
    expect(after).toEqual({ best: { 'courier-1': entry }, imported: { 'courier-1': entry }, ghost: 'imported' });
    expect(migrateStoredReplays(after, 'courier-1', level)).toBe(after); // nothing left to do
  });

  it('stay as they are for a level that changed, and for other levels', () => {
    const store = stored();
    expect(migrateStoredReplays(store, 'courier-1', edited)).toBe(store);
    expect(migrateStoredReplays(store, 'test-1', level)).toBe(store);
    expect(migrateStoredReplays(emptyReplayStore(), 'courier-1', level)).toEqual(emptyReplayStore());
  });
});

describe.skipIf(!wasmBuilt)('bv1. codes (real WASM)', () => {
  it('still play to the finish, and import as bv2.', async () => {
    const module = await loadNodeWasm();
    const game = new module.Game();
    try {
      expect(playReplay(module, game, level, migrated())).toMatchObject({ completed: true, results: { ticks: 882 } });
    } finally {
      game.delete();
    }
    const outcome = await importReplay(CODE, {
      levels: [{ id: 'courier-1', file: 'courier-1.json' }],
      loadLevel: async () => level,
      module,
      createGame: () => new module.Game(),
      release: () => undefined,
    });
    expect(outcome).toMatchObject({ ok: true, ticks: 882, code: encodeReplay(migrated()) });
  });
});
