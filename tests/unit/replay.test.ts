import { describe, expect, it } from 'vitest';
import type { CoreLevel } from '../../src/lib/levelData';
import type { InputState } from '../../src/wasm/loader';
import {
  INPUT_BIT,
  MAX_REPLAY_TICKS,
  ReplayCursor,
  ReplayRecorder,
  bitsToInput,
  canonicalLevelJson,
  decodeReplay,
  encodeReplay,
  fnv1a64,
  inputToBits,
  isFullRun,
  isReplayable,
  levelHash,
  playReplay,
  replayProblem,
  replayTicks,
  trimReplay,
  type Replay,
  type ReplayGame,
} from '../../src/game/replay';

const level = (extra: Partial<CoreLevel> = {}): CoreLevel => ({
  name: 'Test',
  description: 'words',
  spawn: { x: 0, y: -1 },
  platforms: [{ position: { x: 0, y: -2 }, size: { x: 10, y: 0.2 } }],
  goals: [{ position: { x: 4, y: -1.5 }, size: { x: 1, y: 1 } }],
  ...extra,
});

const sample = (): Replay => ({
  simVersion: 1,
  levelId: 'test-1',
  levelHash: levelHash(level()),
  checkpoint: null,
  runs: [{ bits: 0, length: 10 }, { bits: INPUT_BIT.right, length: 300 }, { bits: INPUT_BIT.right | INPUT_BIT.jump, length: 20 }, { bits: INPUT_BIT.swap, length: 1 }],
});

describe('input bits', () => {
  it('round-trip every combination of the five keys', () => {
    for (let bits = 0; bits < 32; bits++) expect(inputToBits(bitsToInput(bits))).toBe(bits);
  });
  it('map each key to its own bit', () => {
    const none: InputState = { left: false, right: false, jump: false, abilityKey: false, swap: false };
    expect(inputToBits({ ...none, left: true })).toBe(1);
    expect(inputToBits({ ...none, right: true })).toBe(2);
    expect(inputToBits({ ...none, jump: true })).toBe(4);
    expect(inputToBits({ ...none, abilityKey: true })).toBe(8);
    expect(inputToBits({ ...none, swap: true })).toBe(16);
  });
  it('refills the object it is given', () => {
    const into = bitsToInput(31);
    expect(bitsToInput(2, into)).toBe(into);
    expect(into).toEqual({ left: false, right: true, jump: false, abilityKey: false, swap: false });
  });
});

describe('level hash', () => {
  it('ignores key order, name and description', () => {
    const a = level();
    const b: CoreLevel = { goals: a.goals, platforms: a.platforms, spawn: a.spawn, description: 'other', name: 'Renamed' };
    expect(canonicalLevelJson(a)).toBe(canonicalLevelJson(b));
    expect(levelHash(a)).toBe(levelHash(b));
  });
  it('changes with anything the simulation can see', () => {
    const base = levelHash(level());
    expect(levelHash(level({ spawn: { x: 0.5, y: -1 } }))).not.toBe(base);
    expect(levelHash(level({ goals: [{ position: { x: 4, y: -1.5 }, size: { x: 1, y: 1.1 } }] }))).not.toBe(base);
    expect(levelHash(level({ killY: -20 }))).not.toBe(base);
  });
  it('is 16 hex digits and matches the FNV-1a 64 test vectors', () => {
    expect(levelHash(level())).toMatch(/^[0-9a-f]{16}$/);
    expect(fnv1a64(new Uint8Array([]))).toBe(0xcbf29ce484222325n);
    expect(fnv1a64(new TextEncoder().encode('a'))).toBe(0xaf63dc4c8601ec8cn);
    expect(fnv1a64(new TextEncoder().encode('foobar'))).toBe(0x85944171f73967e8n);
  });
  it('writes compact sorted JSON, keeps -0 and drops undefined', () => {
    const text = canonicalLevelJson({ platforms: [{ position: { x: -0, y: 1.5 }, size: { x: 2, y: 0.2 }, oneWay: true }], killY: undefined });
    expect(text).toBe('{"platforms":[{"oneWay":true,"position":{"x":-0,"y":1.5},"size":{"x":2,"y":0.2}}]}');
  });
  it('a level without a spawn cannot be recorded', () => {
    expect(isReplayable(level())).toBe(true);
    expect(isReplayable(level({ spawn: undefined }))).toBe(false);
  });
});

describe('encode and decode', () => {
  it('round-trips, and the text is the canonical form', () => {
    const replay = sample();
    const text = encodeReplay(replay);
    expect(text.startsWith('bv1.')).toBe(true);
    expect(text).toMatch(/^bv1\.[A-Za-z0-9_-]+$/);
    const decoded = decodeReplay(text);
    expect(decoded).toEqual({ ok: true, replay });
    if (decoded.ok) expect(encodeReplay(decoded.replay)).toBe(text);
  });
  it('merges adjacent runs with equal keys and drops empty ones', () => {
    const split: Replay = { ...sample(), runs: [{ bits: 2, length: 5 }, { bits: 2, length: 0 }, { bits: 2, length: 5 }, { bits: 0, length: 1 }] };
    const whole: Replay = { ...sample(), runs: [{ bits: 2, length: 10 }, { bits: 0, length: 1 }] };
    expect(encodeReplay(split)).toBe(encodeReplay(whole));
  });
  it('keeps a checkpoint start, a long id and a non-ASCII id', () => {
    for (const levelId of ['courier-3', 'x'.repeat(128), 'Ünïcode-層']) {
      const replay: Replay = { ...sample(), levelId, checkpoint: 3 };
      expect(decodeReplay(encodeReplay(replay))).toEqual({ ok: true, replay });
    }
    expect(isFullRun({ checkpoint: null })).toBe(true);
    expect(isFullRun({ checkpoint: 0 })).toBe(false);
  });
  it('is short: a minute of play is a few hundred characters', () => {
    const runs = Array.from({ length: 150 }, (_, i) => ({ bits: i % 2 === 0 ? INPUT_BIT.right : INPUT_BIT.right | INPUT_BIT.jump, length: 24 }));
    const text = encodeReplay({ ...sample(), runs });
    expect(replayTicks({ runs })).toBe(3600);
    expect(text.length).toBeLessThan(500);
  });
  it('reads a code wrapped over lines and padded with spaces', () => {
    const text = encodeReplay(sample());
    const wrapped = `  ${text.slice(0, 20)}\n${text.slice(20, 40)}\r\n\t${text.slice(40)}  `;
    expect(decodeReplay(wrapped)).toEqual({ ok: true, replay: sample() });
  });
  it('rejects a damaged code with a reason, never throws', () => {
    const text = encodeReplay(sample());
    const flipped = `${text.slice(0, 12)}${text[12] === 'A' ? 'B' : 'A'}${text.slice(13)}`;
    const cases = ['', 'hello', 'bv1.', 'bv1.!!!!', 'bv1.A', text.slice(0, text.length - 3), `${text}AAAA`, flipped, text.replace('bv1.', 'bv2.')];
    for (const bad of cases) {
      const result = decodeReplay(bad);
      expect(result.ok, bad).toBe(false);
      if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
    }
  });
  it('rejects a replay longer than the limit', () => {
    const long: Replay = { ...sample(), runs: [{ bits: 0, length: MAX_REPLAY_TICKS + 1 }] };
    expect(decodeReplay(encodeReplay(long)).ok).toBe(false);
    expect(decodeReplay(encodeReplay({ ...long, runs: [{ bits: 0, length: MAX_REPLAY_TICKS }] })).ok).toBe(true);
  });
  it('matches an encoding made independently (Python, from the spec): the same bytes in both directions', () => {
    const replay: Replay = { simVersion: 1, levelId: 'a', levelHash: '0123456789abcdef', checkpoint: 2, runs: [{ bits: 2, length: 3 }, { bits: 6, length: 1 }] };
    const text = 'bv1.AQFhASNFZ4mrze8DAkIGZHJbLw';
    expect(encodeReplay(replay)).toBe(text);
    expect(decodeReplay(text)).toEqual({ ok: true, replay });
  });
});

describe('cursor', () => {
  it('yields the keys of each tick in order, then -1', () => {
    const cursor = new ReplayCursor([{ bits: 2, length: 2 }, { bits: 0, length: 1 }, { bits: 6, length: 2 }]);
    const seen: number[] = [];
    for (let bits = cursor.next(); bits >= 0; bits = cursor.next()) seen.push(bits);
    expect(seen).toEqual([2, 2, 0, 6, 6]);
    expect(cursor.position).toBe(5);
    expect(cursor.next()).toBe(-1);
    cursor.reset();
    expect(cursor.next()).toBe(2);
    expect(cursor.position).toBe(1);
  });
  it('skips empty runs', () => {
    const cursor = new ReplayCursor([{ bits: 1, length: 0 }, { bits: 3, length: 1 }]);
    expect(cursor.next()).toBe(3);
    expect(cursor.next()).toBe(-1);
  });
});

describe('recorder', () => {
  const start = { levelId: 'test-1', levelHash: levelHash(level()), checkpoint: null } as const;

  it('run-length encodes the ticks it is given', () => {
    const recorder = new ReplayRecorder();
    expect(recorder.recording).toBe(false);
    expect(recorder.toReplay()).toBeNull();
    recorder.begin(start);
    for (const bits of [0, 0, 2, 2, 2, 6, 0]) recorder.push(bits);
    expect(recorder.ticks).toBe(7);
    expect(recorder.toReplay()).toEqual({
      simVersion: 1, ...start,
      runs: [{ bits: 0, length: 2 }, { bits: 2, length: 3 }, { bits: 6, length: 1 }, { bits: 0, length: 1 }],
    });
  });
  it('returns a copy, so recording on does not change a finished replay', () => {
    const recorder = new ReplayRecorder();
    recorder.begin(start);
    recorder.push(2);
    const snapshot = recorder.toReplay()!;
    recorder.push(2);
    expect(replayTicks(snapshot)).toBe(1);
    expect(replayTicks(recorder.toReplay()!)).toBe(2);
  });
  it('begin starts over; clear stops recording', () => {
    const recorder = new ReplayRecorder();
    recorder.begin(start);
    recorder.push(1);
    recorder.begin({ ...start, checkpoint: 1 });
    expect(recorder.ticks).toBe(0);
    recorder.push(1);
    expect(recorder.toReplay()?.checkpoint).toBe(1);
    recorder.clear();
    recorder.push(1);
    expect(recorder.recording).toBe(false);
    expect(recorder.ticks).toBe(0);
  });
  it('stops at the limit and gives no replay', () => {
    const recorder = new ReplayRecorder();
    recorder.begin(start);
    for (let i = 0; i < MAX_REPLAY_TICKS; i++) recorder.push(2);
    expect(recorder.recording).toBe(true);
    recorder.push(2);
    expect(recorder.overflowed).toBe(true);
    expect(recorder.recording).toBe(false);
    expect(recorder.toReplay()).toBeNull();
  });
});

describe('trimReplay', () => {
  it('keeps the first n ticks, cutting a run in the middle', () => {
    expect(trimReplay(sample(), 12).runs).toEqual([{ bits: 0, length: 10 }, { bits: 2, length: 2 }]);
    expect(replayTicks(trimReplay(sample(), 0))).toBe(0);
    expect(replayTicks(trimReplay(sample(), 99999))).toBe(replayTicks(sample()));
  });
});

describe('replayProblem', () => {
  const expected = { levelId: 'test-1', levelHash: levelHash(level()) };
  it('accepts a replay of this level, version and content', () => {
    expect(replayProblem(sample(), expected)).toBeNull();
  });
  it('names what is wrong', () => {
    expect(replayProblem({ ...sample(), simVersion: 0 }, expected)).toMatch(/simulation version/);
    expect(replayProblem({ ...sample(), levelId: 'other' }, expected)).toMatch(/"other"/);
    expect(replayProblem({ ...sample(), levelHash: '0'.repeat(16) }, expected)).toMatch(/changed/);
  });
});

/** A fake `Game` that records what it was driven with and "completes" after a given number of ticks. */
const fakeGame = (completeAfter: number | null, hasCheckpoint = true) => {
  const calls: string[] = [];
  const inputs: InputState[] = [];
  let ticks = 0;
  let onComplete: ((r: { ticks: number; respawns: number; collected: number; collectibles: number }) => void) | null = null;
  const game: ReplayGame = {
    setLevelCompleteCallback: (cb) => { onComplete = cb; },
    loadLevel: () => { calls.push('load'); ticks = 0; },
    restoreCheckpoint: (index) => { calls.push(`restore ${index}`); return hasCheckpoint; },
    handleInput: (input) => { calls.push('input'); inputs.push({ ...input }); },
    update: (dt) => {
      calls.push(`update ${dt}`);
      ticks++;
      if (completeAfter !== null && ticks === completeAfter) onComplete?.({ ticks, respawns: 1, collected: 2, collectibles: 3 });
    },
  };
  return { game, calls, inputs };
};

describe('playReplay', () => {
  it('loads, then plays handleInput + update(1/60) per tick, in order', () => {
    const { game, calls, inputs } = fakeGame(null);
    const result = playReplay(game, level(), { ...sample(), runs: [{ bits: INPUT_BIT.right, length: 2 }, { bits: INPUT_BIT.swap, length: 1 }] });
    expect(calls).toEqual(['load', 'input', `update ${1 / 60}`, 'input', `update ${1 / 60}`, 'input', `update ${1 / 60}`]);
    expect(inputs.map(inputToBits)).toEqual([2, 2, 16]);
    expect(result).toEqual({ completed: false, ticks: 3, reason: expect.stringMatching(/ends before/) });
  });
  it('stops when the level completes and reports what the game counted', () => {
    const { game, inputs } = fakeGame(5);
    const result = playReplay(game, level(), sample());
    expect(inputs).toHaveLength(5);
    expect(result).toEqual({ completed: true, ticks: 5, results: { ticks: 5, respawns: 1, collected: 2, collectibles: 3 } });
  });
  it('restores the checkpoint the run started from, and fails when the level has none', () => {
    const ok = fakeGame(1);
    expect(playReplay(ok.game, level(), { ...sample(), checkpoint: 2 }).completed).toBe(true);
    expect(ok.calls.slice(0, 2)).toEqual(['load', 'restore 2']);
    const missing = fakeGame(1, false);
    expect(playReplay(missing.game, level(), { ...sample(), checkpoint: 2 })).toEqual({ completed: false, ticks: 0, reason: expect.stringMatching(/no checkpoint 2/) });
  });
});
