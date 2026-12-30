import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  REPLAY_SIM_VERSION,
  decodeReplay,
  encodeReplay,
  fnv1a64,
  isFullRun,
  levelHash,
  playReplay,
  replayTicks,
  type Replay,
} from '../../src/game/replay';
import { loadSimLevel } from '../../src/game/simLevel';
import { normalizeLevelData } from '../../src/lib/levelData';
import { encodeLevel } from '../../src/lib/levelEncoder';
import { normalizeLevelManifest } from '../../src/lib/levelManifest';
import type { GameModule } from '../../src/wasm/loader';
import { loadNodeWasm, readLevelFile, wasmBuilt } from './wasmHarness';

/**
 * The golden replays (tests/replays/<id>.replay, recorded by the native bot: `npm run record:replays`): one per shipped
 * level, each a complete run. The native test (tests/native/replay_tests.cpp, `npm run test:sim`) plays them against
 * the C++ simulation; here the files are checked against the TypeScript side (the level blob, the codec, the hash) and,
 * when the WASM module is built, played through the real `Game` the browser uses. Along the way `Game.stateHash()` must match tests/replays/<id>.trace, written
 * by the native build: the native-vs-WASM determinism gate for every state field. CI builds the module before the unit
 * tests.
 */

const root = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const read = (path: string): string => readFileSync(root(path), 'utf8');
const levelFile = (id: string): Buffer => readFileSync(root(`tests/replays/levels/${id}.level`));

type Golden = {
  id: string;
  code: string;
  replay: Replay;
  counts: { ticks: number; respawns: number; collected: number; collectibles: number };
};

const manifest = normalizeLevelManifest(JSON.parse(read('public/levels/manifest.json')));
const coreLevel = (file: string) => normalizeLevelData(readLevelFile(file)).coreLevel;

/** tests/replays/<id>.trace (tests/native/state_trace.hpp): stateHash() after the load, every 60th tick and the last. */
const loadTrace = (id: string): Map<number, string> => {
  const trace = new Map<number, string>();
  for (const line of read(`tests/replays/${id}.trace`).split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    const match = /^(\d+) ([0-9a-f]{16})$/.exec(line);
    if (!match) throw new Error(`${id}.trace: bad line "${line}"`);
    trace.set(Number(match[1]), match[2]);
  }
  return trace;
};

const loadGolden = (id: string): Golden => {
  const lines = read(`tests/replays/${id}.replay`).split('\n');
  const comments = lines.filter((line) => line.startsWith('#'));
  const code = lines.filter((line) => !line.startsWith('#')).join('').trim();
  const match = /ticks=(\d+) respawns=(\d+) collected=(\d+)\/(\d+)/.exec(comments.join('\n'));
  if (!match) throw new Error(`${id}.replay has no "# ticks=N respawns=N collected=a/b" comment`);
  const decoded = decodeReplay(code);
  if (!decoded.ok) throw new Error(`${id}.replay does not decode: ${decoded.error}`);
  if ('legacyLevelHash' in decoded.replay) throw new Error(`${id}.replay is an old bv1. code: npm run record:replays`);
  return {
    id,
    code,
    replay: decoded.replay,
    counts: { ticks: Number(match[1]), respawns: Number(match[2]), collected: Number(match[3]), collectibles: Number(match[4]) },
  };
};

describe('golden replays (files)', () => {
  it('REPLAY_SIM_VERSION is SIM_VERSION in cpp/src/sim/SimVersion.hpp', () => {
    const match = /constexpr\s+int\s+SIM_VERSION\s*=\s*(\d+)\s*;/.exec(read('cpp/src/sim/SimVersion.hpp'));
    expect(match, 'SIM_VERSION not found in cpp/src/sim/SimVersion.hpp').not.toBeNull();
    expect(REPLAY_SIM_VERSION).toBe(Number(match![1]));
  });

  it('has a level file, a replay and a state trace for every shipped level, and nothing else', () => {
    const ids = manifest.map((entry) => entry.id).sort();
    const stems = (dir: string, extension: string) => readdirSync(root(dir)).filter((name) => name.endsWith(extension)).map((name) => name.slice(0, -extension.length)).sort();
    expect(stems('tests/replays', '.replay')).toEqual(ids);
    expect(stems('tests/replays', '.trace')).toEqual(ids);
    expect(stems('tests/replays/levels', '.level')).toEqual(ids);
  });

  describe.each(manifest.map((entry) => [entry.id, entry.file] as const))('%s', (id, file) => {
    it('has a level file that is the blob of the level as normalized now', () => {
      expect(levelFile(id).equals(encodeLevel(coreLevel(file))), `tests/replays/levels/${id}.level is stale: run npm run gen:replay-levels, then npm run record:replays`).toBe(true);
    });

    it('has a replay that decodes, re-encodes to the same text and belongs to this level and this build', () => {
      const golden = loadGolden(id);
      expect(encodeReplay(golden.replay)).toBe(golden.code);
      expect(golden.replay.levelId).toBe(id);
      expect(golden.replay.simVersion).toBe(REPLAY_SIM_VERSION);
      expect(isFullRun(golden.replay)).toBe(true);
      expect(golden.replay.levelHash, `${id} changed since its replay was recorded: npm run gen:replay-levels, then npm run record:replays`).toBe(levelHash(coreLevel(file)));
      expect(golden.replay.levelHash).toBe(fnv1a64(levelFile(id)).toString(16).padStart(16, '0'));
      // Recorded tight: the last tick is the one that finishes the level, which the simulation counts as the tick before.
      expect(replayTicks(golden.replay)).toBe(golden.counts.ticks + 1);
    });
  });
});

describe.skipIf(!wasmBuilt)('golden replays (real WASM)', () => {
  let module: GameModule;
  beforeAll(async () => {
    module = await loadNodeWasm();
  });
  const games: { delete(): void }[] = [];
  afterAll(() => {
    while (games.length) games.pop()?.delete();
  });

  it.each(manifest.map((entry) => [entry.id, entry.file] as const))('%s completes with the recorded counts and the native state trace', (id, file) => {
    const golden = loadGolden(id);
    const trace = loadTrace(id);
    const game = new module.Game();
    games.push(game);
    // Tick 0: right after the load (playReplay loads again; a load with no tick between leaves the same state).
    expect(loadSimLevel(module, game, coreLevel(file))).toBe(true);
    expect(game.levelHash()).toBe(golden.replay.levelHash);
    const seen = new Map<number, string>([[0, game.stateHash()]]);
    const result = playReplay(module, game, coreLevel(file), golden.replay, (tick) => {
      if (trace.has(tick)) seen.set(tick, game.stateHash());
    });
    expect(result.completed, result.completed ? '' : result.reason).toBe(true);
    if (!result.completed) return;
    expect(result.results).toEqual(golden.counts);
    expect(result.ticks).toBe(replayTicks(golden.replay));
    // The WASM build agrees with the native one on every state field, bit for bit, along the whole run.
    expect(trace.size).toBeGreaterThan(2);
    expect(seen, `${id}: the WASM state differs from tests/replays/${id}.trace (written by the native build)`).toEqual(trace);
  });

  it('plays the same on a Game that has played another level first', () => {
    const [first, second] = [manifest[0], manifest[manifest.length - 1]];
    const worn = new module.Game();
    games.push(worn);
    const goldenFirst = loadGolden(first.id);
    const goldenSecond = loadGolden(second.id);
    // The first level's replay, then the last level's on the same Game: nothing may carry over a load.
    expect(playReplay(module, worn, coreLevel(first.file), goldenFirst.replay).completed).toBe(true);
    const result = playReplay(module, worn, coreLevel(second.file), goldenSecond.replay);
    expect(result.completed).toBe(true);
    if (result.completed) expect(result.results).toEqual(goldenSecond.counts);
  });
});
