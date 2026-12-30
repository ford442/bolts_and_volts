import type { ProgressStorage } from './session';
import type { CoreLevel } from '../lib/levelData';
import { decodeReplay, encodeReplay, isFullRun, replayTicks, resolveReplay, type Replay } from './replay';

/**
 * What is remembered about replays, in `localStorage` under its own key (progress stays as it is): per level the best
 * full run of this player and, optionally, one imported run to race; and which of the two the ghost shows. Pure
 * (storage is passed in), so it is unit-tested without a browser. Anything unreadable is dropped, never thrown.
 */

export const REPLAYS_KEY = 'bolts-and-volts:replays:v1';

/** A replay as stored: its text form (the same string export gives) and its finish time in ticks, as the simulation counted it. */
export type StoredReplay = { code: string; ticks: number };

export type GhostMode = 'off' | 'best' | 'imported';
export const GHOST_MODES: readonly GhostMode[] = ['off', 'best', 'imported'];

export type ReplayStore = {
  /** Level id -> the fastest full run of this player on the current version of the level. */
  best: Record<string, StoredReplay>;
  /** Level id -> a replay brought in by code (verified at import). */
  imported: Record<string, StoredReplay>;
  ghost: GhostMode;
};

export const emptyReplayStore = (): ReplayStore => ({ best: {}, imported: {}, ghost: 'best' });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Keep an entry only when its code decodes, names the level it is filed under and is a full run. */
const readEntries = (value: unknown): Record<string, StoredReplay> => {
  const out: Record<string, StoredReplay> = {};
  if (!isRecord(value)) return out;
  for (const [levelId, entry] of Object.entries(value)) {
    if (!isRecord(entry) || typeof entry.code !== 'string') continue;
    const decoded = decodeReplay(entry.code);
    if (!decoded.ok || decoded.replay.levelId !== levelId || !isFullRun(decoded.replay)) continue;
    // The finish time the simulation counted: never more than the replay's own length (a hand-edited value is capped).
    const length = replayTicks(decoded.replay);
    out[levelId] = { code: entry.code, ticks: Number.isInteger(entry.ticks) && (entry.ticks as number) >= 0 && (entry.ticks as number) <= length ? (entry.ticks as number) : length };
  }
  return out;
};

export const parseReplayStore = (raw: string | null): ReplayStore => {
  if (!raw) return emptyReplayStore();
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return emptyReplayStore();
  }
  if (!isRecord(data)) return emptyReplayStore();
  const ghost = GHOST_MODES.find((mode) => mode === data.ghost) ?? 'best';
  return { best: readEntries(data.best), imported: readEntries(data.imported), ghost };
};

export const loadReplayStore = (storage: ProgressStorage | null): ReplayStore => {
  try {
    return parseReplayStore(storage?.getItem(REPLAYS_KEY) ?? null);
  } catch {
    return emptyReplayStore();
  }
};

/** Best effort, like progress: a full or blocked store loses a replay, not the game. */
export const saveReplayStore = (storage: ProgressStorage | null, store: ReplayStore): boolean => {
  try {
    storage?.setItem(REPLAYS_KEY, JSON.stringify(store));
    return storage !== null;
  } catch {
    return false;
  }
};

export const clearReplayStore = (storage: ProgressStorage | null): void => {
  try {
    storage?.removeItem(REPLAYS_KEY);
  } catch {
    // Nothing to clear if the store cannot be reached.
  }
};

/**
 * Rewrite the runs stored for `levelId` as `bv1.` codes in today's format. Called when the level is loaded, the first
 * moment its content is at hand to compare with. A code recorded on another version of the level stays as it is: it can
 * no more be raced than a `bv2.` one of that version. Returns `store` itself when nothing changed.
 */
export const migrateStoredReplays = (store: ReplayStore, levelId: string, level: CoreLevel): ReplayStore => {
  const migrated = (entries: Record<string, StoredReplay>): Record<string, StoredReplay> => {
    const entry = entries[levelId];
    const decoded = entry ? decodeReplay(entry.code) : null;
    if (!decoded?.ok || !('legacyLevelHash' in decoded.replay)) return entries;
    const resolved = resolveReplay(decoded.replay, { levelId, level });
    return resolved.ok ? { ...entries, [levelId]: { ...entry, code: encodeReplay(resolved.replay) } } : entries;
  };
  const best = migrated(store.best);
  const imported = migrated(store.imported);
  return best === store.best && imported === store.imported ? store : { ...store, best, imported };
};

/**
 * Offer a finished run as the level's best. `ticks` is what playing it measured (the length of the finished run). Only
 * a full run counts, and only when it is faster than the stored one. Returns a new store, and whether it improved.
 */
export const withBestReplay = (store: ReplayStore, code: string, replay: Replay, ticks: number): { store: ReplayStore; improved: boolean } => {
  if (!isFullRun(replay)) return { store, improved: false };
  const previous = store.best[replay.levelId];
  if (previous && previous.ticks <= ticks) return { store, improved: false };
  return { store: { ...store, best: { ...store.best, [replay.levelId]: { code, ticks } } }, improved: true };
};

/** Keep a verified imported replay for its level (replacing an earlier import), and show it as the ghost. */
export const withImportedReplay = (store: ReplayStore, code: string, replay: Replay, ticks: number): ReplayStore => ({
  ...store,
  imported: { ...store.imported, [replay.levelId]: { code, ticks } },
  ghost: 'imported',
});

export const withGhostMode = (store: ReplayStore, ghost: GhostMode): ReplayStore => ({ ...store, ghost });

/** The stored replay the ghost shows on `levelId`: the chosen one, if the level has it. */
export const ghostSource = (store: ReplayStore, levelId: string): StoredReplay | null => {
  if (store.ghost === 'off') return null;
  return (store.ghost === 'imported' ? store.imported[levelId] : store.best[levelId]) ?? null;
};
