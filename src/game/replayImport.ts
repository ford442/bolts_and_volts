import type { CoreLevel } from '../lib/levelData';
import type { LevelManifestEntry } from '../lib/levelManifest';
import type { ByteHeap } from '../wasm/loader';
import {
  decodeReplay, encodeReplay, isFullRun, playReplay, resolveReplay, trimReplay,
  type Replay, type ReplayGame,
} from './replay';

/**
 * Taking a replay code from outside (pasted from someone else): decode it, find its level, check that it was made on
 * this version of that level, then **play it** headlessly in a scratch game and keep it only when it finishes the
 * level. The time that counts is what playing it measured, never anything the code says about itself, so a code
 * cannot claim a time it did not run. A code of the older `bv1.` format is taken too, and comes out as `bv2.`. This is also what a leaderboard server would do, with the same native simulation.
 */

export type ImportDeps = {
  levels: readonly LevelManifestEntry[];
  /** The normalized level for a manifest id, or null when it cannot be fetched. */
  loadLevel: (entry: LevelManifestEntry) => Promise<CoreLevel | null>;
  /** The module the scratch games belong to. */
  module: ByteHeap;
  /** A scratch game to play the replay in; released with `release` afterwards. */
  createGame: () => ReplayGame;
  release: (game: ReplayGame) => void;
};

export type ImportOutcome =
  | { ok: true; replay: Replay; /** The canonical text, cut at the finish. */ code: string; /** Ticks of the finished run, as the simulation counted them. */ ticks: number; levelName: string }
  | { ok: false; error: string };

const fail = (error: string): ImportOutcome => ({ ok: false, error });

export const importReplay = async (text: string, deps: ImportDeps): Promise<ImportOutcome> => {
  const decoded = decodeReplay(text);
  if (!decoded.ok) return fail(decoded.error);
  const { levelId } = decoded.replay;
  const entry = deps.levels.find((level) => level.id === levelId);
  if (!entry) return fail(`This game has no level "${levelId}".`);
  if (!isFullRun(decoded.replay)) return fail('Only a run from the start of a level can be raced (this one resumed from a checkpoint).');
  const level = await deps.loadLevel(entry);
  if (!level) return fail(`Could not load "${entry.name ?? entry.id}" to check the replay.`);
  const resolved = resolveReplay(decoded.replay, { levelId: entry.id, level });
  if (!resolved.ok) return fail(resolved.error);
  const { replay } = resolved;
  const game = deps.createGame();
  try {
    const result = playReplay(deps.module, game, level, replay);
    if (!result.completed) return fail(`It does not finish the level: ${result.reason}`);
    const finished = trimReplay(replay, result.ticks);
    return { ok: true, replay: finished, code: encodeReplay(finished), ticks: result.results.ticks, levelName: entry.name ?? entry.id };
  } finally {
    deps.release(game);
  }
};
