import type { CoreLevel } from '../lib/levelData';
import { encodeLevel } from '../lib/levelEncoder';
import type { ByteHeap, Game, InputState } from '../wasm/loader';
import { loadSimLevel, type LevelGame } from './simLevel';
import { FIXED_STEP } from './timing';

/**
 * Replays: a run is its level plus the keys held on every tick. The simulation is deterministic with a fixed 1/60 step
 * (and bit-identical in the native tests and in WASM), so those inputs replay the run exactly. Pure (no DOM, no WASM
 * module of its own), so the codec and the recorder are unit-tested without a browser. The wire format is specified in
 * docs/architecture/replays.md; tests/native/replay_tests.cpp decodes the same strings in C++.
 */

/**
 * `SIM_VERSION` in cpp/src/sim/SimVersion.hpp (tests/unit/replay.test.ts fails when they differ). A replay of another
 * version is neither played nor trusted: the same inputs may no longer give the same run.
 */
export const REPLAY_SIM_VERSION = 1;
/** Text form: this prefix, then the base64url of the binary form. */
export const REPLAY_PREFIX = 'bv2.';
/** The older text form: the same bytes, but the level hash in them is `legacyLevelHash`. Read, never written. */
export const LEGACY_REPLAY_PREFIX = 'bv1.';
/** Longest run a replay may hold (30 minutes): bounds the recorder's memory and the cost of verifying an import. */
export const MAX_REPLAY_TICKS = 60 * 60 * 30;
const MAX_LEVEL_ID_BYTES = 128;
const MAX_RUNS = MAX_REPLAY_TICKS;

// --- Input bits ----------------------------------------------------------------------------------------------

/** One tick's keys as bits (the order of `InputState`, then `swap`). */
export const INPUT_BIT = { left: 1, right: 2, jump: 4, ability: 8, swap: 16 } as const;
export const INPUT_BITS_MASK = 31;

export const inputToBits = (input: InputState): number =>
  (input.left ? INPUT_BIT.left : 0)
  | (input.right ? INPUT_BIT.right : 0)
  | (input.jump ? INPUT_BIT.jump : 0)
  | (input.abilityKey ? INPUT_BIT.ability : 0)
  | (input.swap ? INPUT_BIT.swap : 0);

/** Fresh object (or `into` refilled): `handleInput` copies the fields, so a reused one is fine too. */
export const bitsToInput = (bits: number, into?: InputState): InputState => {
  const input = into ?? { left: false, right: false, jump: false, abilityKey: false, swap: false };
  input.left = (bits & INPUT_BIT.left) !== 0;
  input.right = (bits & INPUT_BIT.right) !== 0;
  input.jump = (bits & INPUT_BIT.jump) !== 0;
  input.abilityKey = (bits & INPUT_BIT.ability) !== 0;
  input.swap = (bits & INPUT_BIT.swap) !== 0;
  return input;
};

// --- Level content hash --------------------------------------------------------------------------------------

const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const serialize = (value: unknown): string => {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'number': return !Number.isFinite(value) ? 'null' : Object.is(value, -0) ? '-0' : String(value);
    case 'string': return JSON.stringify(value);
    case 'boolean': return value ? 'true' : 'false';
    case 'object': {
      if (Array.isArray(value)) return `[${value.map((item) => (item === undefined ? 'null' : serialize(item))).join(',')}]`;
      if (!isPlain(value)) return 'null';
      const record = value;
      const entries = Object.keys(value)
        .filter((key) => record[key] !== undefined)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${serialize(record[key])}`);
      return `{${entries.join(',')}}`;
    }
    default: return 'null';
  }
};

/**
 * What `bv1.` replays hashed: the normalized level as one line of JSON, keys sorted, no spaces, no `name` and
 * `description`. Frozen: it exists only to recognize the level of a `bv1.` code (`legacyLevelHash`).
 */
const canonicalLevelJson = (level: CoreLevel): string => {
  const rest: Record<string, unknown> = { ...level };
  delete rest.name;
  delete rest.description;
  return serialize(rest);
};

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** FNV-1a, 64 bits, over `bytes`. */
export const fnv1a64 = (bytes: Uint8Array): bigint => {
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash;
};

const fnv1a32 = (bytes: Uint8Array, length = bytes.length): number => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < length; i++) hash = Math.imul(hash ^ bytes[i], 0x01000193) >>> 0;
  return hash >>> 0;
};

const hex64 = (hash: bigint): string => hash.toString(16).padStart(16, '0');

/**
 * The level hash: FNV-1a 64 of the level blob, 16 lowercase hex digits. The blob is the level exactly as the simulation
 * sees it, so the hash changes with anything that can change a run and with nothing else (not a name, not a digit past
 * float32). The simulation computes the same value (`Game.levelHash()`). Not a security measure, a "same level?" check.
 */
export const levelHash = (level: CoreLevel): string => hex64(fnv1a64(encodeLevel(level)));

/** The level hash inside a `bv1.` code. */
export const legacyLevelHash = (level: CoreLevel): string => hex64(fnv1a64(utf8(canonicalLevelJson(level))));

/**
 * A level can be recorded when its start is fixed. Without a `spawn` the player keeps whatever position and velocity the
 * previous level left, so a run depends on history, not on the level and the inputs alone.
 */
export const isReplayable = (level: CoreLevel): boolean => level.spawn !== undefined;

// --- The replay ----------------------------------------------------------------------------------------------

/** `length` consecutive ticks with the same keys (`bits`, see `INPUT_BIT`). */
export type ReplayRun = { bits: number; length: number };

export type Replay = {
  simVersion: number;
  levelId: string;
  /** `levelHash` of the level it was recorded on. */
  levelHash: string;
  /**
   * The checkpoint the run started from (restored right after the load), or null for the spawn. Only a run from the
   * spawn is a full run: the one a best time and a ghost mean.
   */
  checkpoint: number | null;
  runs: ReplayRun[];
};

/** What a `bv1.` code holds: a replay that knows its level only by `legacyLevelHash`. `resolveReplay` makes it a `Replay`. */
export type LegacyReplay = Omit<Replay, 'levelHash'> & { legacyLevelHash: string };

export const replayTicks = (replay: Pick<Replay, 'runs'>): number => replay.runs.reduce((sum, run) => sum + run.length, 0);

export const isFullRun = (replay: Pick<Replay, 'checkpoint'>): boolean => replay.checkpoint === null;

/** The first `ticks` ticks of `replay` (a copy). */
export const trimReplay = (replay: Replay, ticks: number): Replay => {
  const runs: ReplayRun[] = [];
  let left = Math.max(0, Math.floor(ticks));
  for (const run of replay.runs) {
    if (left <= 0) break;
    const length = Math.min(run.length, left);
    runs.push({ bits: run.bits, length });
    left -= length;
  }
  return { ...replay, runs };
};

/** Reads a replay tick by tick without allocating: `next()` is the keys of the following tick, or -1 at the end. */
export class ReplayCursor {
  private run = 0;
  private inRun = 0;
  private played = 0;

  private readonly runs: readonly ReplayRun[];

  constructor(runs: readonly ReplayRun[]) {
    this.runs = runs;
  }

  get position(): number { return this.played; }

  next(): number {
    while (this.run < this.runs.length && this.inRun >= this.runs[this.run].length) {
      this.run++;
      this.inRun = 0;
    }
    if (this.run >= this.runs.length) return -1;
    this.inRun++;
    this.played++;
    return this.runs[this.run].bits;
  }

  reset(): void {
    this.run = 0;
    this.inRun = 0;
    this.played = 0;
  }
}

// --- Recording -----------------------------------------------------------------------------------------------

export type ReplayStart = { levelId: string; levelHash: string; checkpoint: number | null };

/**
 * Collects the keys of every tick since a level was loaded, run-length encoded. Allocation-free except when the keys
 * change (one object per change). `begin` on every load; `push` once per tick, before the tick runs; `stop` when the
 * run ends. Past `MAX_REPLAY_TICKS` it stops by itself and reports `overflowed`.
 */
export class ReplayRecorder {
  private start: ReplayStart | null = null;
  private runs: ReplayRun[] = [];
  private total = 0;
  private over = false;

  begin(start: ReplayStart): void {
    this.start = { ...start };
    this.runs = [];
    this.total = 0;
    this.over = false;
  }

  /** Discard the run in progress (a level that cannot be replayed was loaded). */
  clear(): void {
    this.start = null;
    this.runs = [];
    this.total = 0;
    this.over = false;
  }

  get recording(): boolean { return this.start !== null && !this.over; }
  get ticks(): number { return this.total; }
  get overflowed(): boolean { return this.over; }
  get info(): ReplayStart | null { return this.start; }

  push(bits: number): void {
    if (!this.start || this.over) return;
    if (this.total >= MAX_REPLAY_TICKS) {
      this.over = true;
      return;
    }
    const last = this.runs[this.runs.length - 1];
    if (last && last.bits === bits) last.length++;
    else this.runs.push({ bits, length: 1 });
    this.total++;
  }

  /** The run so far (a copy), or null when nothing is being recorded or it ran past the limit. */
  toReplay(simVersion: number = REPLAY_SIM_VERSION): Replay | null {
    if (!this.start || this.over) return null;
    return { simVersion, ...this.start, runs: this.runs.map((run) => ({ ...run })) };
  }
}

// --- Binary form and text form -------------------------------------------------------------------------------

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export const toBase64Url = (bytes: Uint8Array): string => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += BASE64URL[b0 >> 2] + BASE64URL[((b0 & 3) << 4) | (b1 >> 4)];
    if (i + 1 < bytes.length) out += BASE64URL[((b1 & 15) << 2) | (b2 >> 6)];
    if (i + 2 < bytes.length) out += BASE64URL[b2 & 63];
  }
  return out;
};

/** Null for anything that is not canonical unpadded base64url (a stray character, an impossible length). */
export const fromBase64Url = (text: string): Uint8Array | null => {
  if (text.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let pos = 0;
  for (let i = 0; i < text.length; i += 4) {
    let acc = 0;
    let bits = 0;
    const group = Math.min(4, text.length - i);
    for (let j = 0; j < group; j++) {
      const value = BASE64URL.indexOf(text[i + j]);
      if (value < 0) return null;
      acc = (acc << 6) | value;
      bits += 6;
    }
    // A group of 2 or 3 characters carries 1 or 2 bytes; the leftover bits must be zero (canonical form).
    const usable = Math.floor(bits / 8);
    const leftover = bits - usable * 8;
    if ((acc & ((1 << leftover) - 1)) !== 0) return null;
    acc >>= leftover;
    for (let k = usable - 1; k >= 0; k--) out[pos++] = (acc >> (8 * k)) & 255;
  }
  return out;
};

const pushVarint = (out: number[], value: number): void => {
  let rest = value;
  while (rest >= 128) {
    out.push((rest % 128) | 128);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
};

/**
 * `bv2.` + base64url of:
 *   varint simVersion · varint n + n bytes of UTF-8 level id · 8 bytes level hash (big endian) ·
 *   varint (checkpoint + 1, or 0 for the spawn) · varint run count · per run, varint ((length - 1) * 32 + bits) ·
 *   4 bytes FNV-1a 32 of everything before them (big endian).
 */
export const encodeReplay = (replay: Replay): string => {
  const id = utf8(replay.levelId);
  const bytes: number[] = [];
  pushVarint(bytes, replay.simVersion);
  pushVarint(bytes, id.length);
  bytes.push(...id);
  const hash = BigInt(`0x${replay.levelHash}`);
  for (let shift = 56n; shift >= 0n; shift -= 8n) bytes.push(Number((hash >> shift) & 0xffn));
  pushVarint(bytes, replay.checkpoint === null ? 0 : replay.checkpoint + 1);
  // Adjacent runs with equal keys are one run in the canonical form.
  const runs: ReplayRun[] = [];
  for (const run of replay.runs) {
    if (run.length <= 0) continue;
    const last = runs[runs.length - 1];
    if (last && last.bits === run.bits) last.length += run.length;
    else runs.push({ ...run });
  }
  pushVarint(bytes, runs.length);
  for (const run of runs) pushVarint(bytes, (run.length - 1) * 32 + (run.bits & INPUT_BITS_MASK));
  const body = Uint8Array.from(bytes);
  const sum = fnv1a32(body);
  const out = new Uint8Array(body.length + 4);
  out.set(body);
  out[body.length] = sum >>> 24;
  out[body.length + 1] = (sum >>> 16) & 255;
  out[body.length + 2] = (sum >>> 8) & 255;
  out[body.length + 3] = sum & 255;
  return REPLAY_PREFIX + toBase64Url(out);
};

export type DecodeResult = { ok: true; replay: Replay | LegacyReplay } | { ok: false; error: string };

const fail = (error: string): DecodeResult => ({ ok: false, error });

/**
 * Reads what `encodeReplay` wrote (whitespace and line breaks anywhere are ignored), or a `bv1.` code, which gives a
 * `LegacyReplay`. Never throws.
 */
export const decodeReplay = (text: string): DecodeResult => {
  const compact = text.replace(/\s+/g, '');
  const legacy = compact.startsWith(LEGACY_REPLAY_PREFIX);
  if (!legacy && !compact.startsWith(REPLAY_PREFIX)) return fail('Not a replay code (it should start with "bv2.").');
  const bytes = fromBase64Url(compact.slice(REPLAY_PREFIX.length));
  if (!bytes || bytes.length < 4 + 2) return fail('The replay code is damaged (not valid base64url).');
  const bodyLength = bytes.length - 4;
  const expected = ((bytes[bodyLength] << 24) | (bytes[bodyLength + 1] << 16) | (bytes[bodyLength + 2] << 8) | bytes[bodyLength + 3]) >>> 0;
  if (fnv1a32(bytes, bodyLength) !== expected) return fail('The replay code is damaged or incomplete (checksum mismatch).');

  let pos = 0;
  const varint = (): number | null => {
    let value = 0;
    let scale = 1;
    for (let i = 0; i < 8; i++) {
      if (pos >= bodyLength) return null;
      const byte = bytes[pos++];
      value += (byte & 127) * scale;
      if ((byte & 128) === 0) return value;
      scale *= 128;
    }
    return null;
  };

  const simVersion = varint();
  const idLength = varint();
  if (simVersion === null || idLength === null) return fail('The replay code is truncated.');
  if (idLength === 0 || idLength > MAX_LEVEL_ID_BYTES || pos + idLength + 8 > bodyLength) return fail('The replay code has a bad level id.');
  let levelId: string;
  try {
    levelId = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(pos, pos + idLength));
  } catch {
    return fail('The replay code has a bad level id.');
  }
  pos += idLength;
  let hash = 0n;
  for (let i = 0; i < 8; i++) hash = (hash << 8n) | BigInt(bytes[pos++]);
  const checkpointCode = varint();
  const runCount = varint();
  if (checkpointCode === null || runCount === null) return fail('The replay code is truncated.');
  if (runCount === 0 || runCount > MAX_RUNS) return fail('The replay code holds no run, or too many.');
  const runs: ReplayRun[] = [];
  let ticks = 0;
  for (let i = 0; i < runCount; i++) {
    const packed = varint();
    if (packed === null) return fail('The replay code is truncated.');
    const bits = packed % 32;
    const length = Math.floor(packed / 32) + 1;
    ticks += length;
    if (ticks > MAX_REPLAY_TICKS) return fail(`The replay is longer than ${MAX_REPLAY_TICKS / 3600} minutes of play.`);
    runs.push({ bits, length });
  }
  if (pos !== bodyLength) return fail('The replay code has extra data after its last run.');
  const run = { simVersion, levelId, checkpoint: checkpointCode === 0 ? null : checkpointCode - 1, runs };
  return { ok: true, replay: legacy ? { ...run, legacyLevelHash: hex64(hash) } : { ...run, levelHash: hex64(hash) } };
};

// --- Compatibility and playback -----------------------------------------------------------------------------

/** Why `replay` cannot be played on this level with this build, or null when it can. */
export const replayProblem = (
  replay: Replay,
  expected: { levelId: string; levelHash: string; simVersion?: number },
): string | null => {
  if (replay.simVersion !== (expected.simVersion ?? REPLAY_SIM_VERSION)) {
    return `It was recorded with simulation version ${replay.simVersion}; this build runs version ${expected.simVersion ?? REPLAY_SIM_VERSION}.`;
  }
  if (replay.levelId !== expected.levelId) return `It is a replay of "${replay.levelId}", not "${expected.levelId}".`;
  if (replay.levelHash !== expected.levelHash) return `The level "${replay.levelId}" has changed since it was recorded.`;
  return null;
};

export type ResolvedReplay = { ok: true; replay: Replay } | { ok: false; error: string };

/**
 * A decoded replay, checked against the level it is about to be played on: ready to play, or why it cannot be. A
 * `bv1.` replay is migrated here, where the level is at hand: when the level is the one it was recorded on (the old hash
 * of it matches), it becomes the same run with today's hash.
 */
export const resolveReplay = (replay: Replay | LegacyReplay, expected: { levelId: string; level: CoreLevel; simVersion?: number }): ResolvedReplay => {
  const hash = levelHash(expected.level);
  let current: Replay;
  if ('legacyLevelHash' in replay) {
    const { legacyLevelHash: recordedOn, ...run } = replay;
    // Another level (or this one, changed): no hash, which matches nothing, so the check below says so.
    current = { ...run, levelHash: recordedOn === legacyLevelHash(expected.level) ? hash : '' };
  } else {
    current = replay;
  }
  const problem = replayProblem(current, { levelId: expected.levelId, levelHash: hash, simVersion: expected.simVersion });
  return problem === null ? { ok: true, replay: current } : { ok: false, error: problem };
};

/** What a replay needs from a `Game`; a fresh one (or any, a load resets it). */
export type ReplayGame = LevelGame & Pick<Game, 'restoreCheckpoint' | 'handleInput' | 'update' | 'setLevelCompleteCallback'>;

export type MissionCounts = { ticks: number; respawns: number; collected: number; collectibles: number };

export type PlayResult =
  | { completed: true; ticks: number; results: MissionCounts }
  | { completed: false; ticks: number; reason: string };

/**
 * Start `game` (of `module`) on `level` the way a run starts (the load, then the checkpoint the replay began from) and play
 * the replay's keys tick by tick (`handleInput`, `update(1/60)`, the loop's own order), until the level completes or
 * the keys run out. `onTick(game)` runs after each tick, for a caller that wants to read the game as it goes.
 * Replaces the game's level-complete callback.
 */
export const playReplay = (module: ByteHeap, game: ReplayGame, level: CoreLevel, replay: Replay, onTick?: (tick: number) => void): PlayResult => {
  const done: { results: MissionCounts | null } = { results: null };
  game.setLevelCompleteCallback((r) => { done.results = { ticks: r.ticks, respawns: r.respawns, collected: r.collected, collectibles: r.collectibles }; });
  if (!loadSimLevel(module, game, level)) return { completed: false, ticks: 0, reason: 'The simulation refused the level.' };
  if (replay.checkpoint !== null && !game.restoreCheckpoint(replay.checkpoint)) {
    return { completed: false, ticks: 0, reason: `The level has no checkpoint ${replay.checkpoint}.` };
  }
  const cursor = new ReplayCursor(replay.runs);
  const input = bitsToInput(0);
  for (let bits = cursor.next(); bits >= 0; bits = cursor.next()) {
    game.handleInput(bitsToInput(bits, input));
    game.update(FIXED_STEP);
    onTick?.(cursor.position);
    if (done.results) return { completed: true, ticks: cursor.position, results: done.results };
  }
  return { completed: false, ticks: cursor.position, reason: 'The replay ends before the level is finished.' };
};
