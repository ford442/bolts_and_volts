import type { CoreLevel } from '../lib/levelData';
import type { LevelManifestEntry } from '../lib/levelManifest';
import {
  decodeReplay, encodeReplay, isFullRun, levelHash, playReplay, replayProblem, trimReplay,
  type Replay, type ReplayGame,
} from './replay';

/**
 * Taking a replay code from outside (pasted from someone else): decode it, find its level, check that it was made on
 * this version of that level, then **play it** headlessly in a scratch game and keep it only when it finishes the
 * level. The time that counts is what playing it measured, never anything the code says about itself, so a code
 * cannot claim a time it did not run. This is also what a leaderboard server would do, with the same native simulation.
 */

export type ImportDeps = {
  levels: readonly LevelManifestEntry[];
  /** The normalized level for a manifest id, or null when it cannot be fetched. */
  loadLevel: (entry: LevelManifestEntry) => Promise<CoreLevel | null>;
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
  const { replay } = decoded;
  const entry = deps.levels.find((level) => level.id === replay.levelId);
  if (!entry) return fail(`This game has no level "${replay.levelId}".`);
  if (!isFullRun(replay)) return fail('Only a run from the start of a level can be raced (this one resumed from a checkpoint).');
  const level = await deps.loadLevel(entry);
  if (!level) return fail(`Could not load "${entry.name ?? entry.id}" to check the replay.`);
  const problem = replayProblem(replay, { levelId: entry.id, levelHash: levelHash(level) });
  if (problem) return fail(problem);
  const game = deps.createGame();
  try {
    const result = playReplay(game, level, replay);
    if (!result.completed) return fail(`It does not finish the level: ${result.reason}`);
    return { ok: true, replay: trimReplay(replay, result.ticks), code: encodeReplay(trimReplay(replay, result.ticks)), ticks: result.results.ticks, levelName: entry.name ?? entry.id };
  } finally {
    deps.release(game);
  }
};
