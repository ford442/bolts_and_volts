import type { LevelManifestEntry } from '../lib/levelManifest';

/**
 * Campaign rules that sit above one level: what the complete screen offers next, whether the simulation is paused,
 * and what is remembered between visits. Pure (storage is passed in), so `GameCanvas` only wires it to React and
 * the unit tests need no browser. One canvas, no routes.
 */

// --- Route: what comes after a level -------------------------------------------------------------------------

export type NextLevel =
  | { kind: 'next'; level: LevelManifestEntry }
  /**
   * The route stops here. `no-next`: the entry names none (absent or blank). `unknown-next`: it names an id the manifest
   * does not have (an authoring mistake worth a warning). `unknown-level`: `currentId` is not in the manifest at all.
   */
  | { kind: 'end'; reason: 'no-next' | 'unknown-next' | 'unknown-level' };

/** Where the complete screen goes from `currentId`: follows the entry's `next` and never wraps around. */
export const resolveNextLevel = (levels: readonly LevelManifestEntry[], currentId: string): NextLevel => {
  const current = levels.find((entry) => entry.id === currentId);
  if (!current) return { kind: 'end', reason: 'unknown-level' };
  const nextId = current.next?.trim();
  if (!nextId) return { kind: 'end', reason: 'no-next' };
  const level = levels.find((entry) => entry.id === nextId);
  return level ? { kind: 'next', level } : { kind: 'end', reason: 'unknown-next' };
};

// --- Overlapping loads -----------------------------------------------------------------------------------------

/**
 * Latest-wins guard for async work that can overlap (level switches while an earlier fetch is still in flight).
 * `begin()` starts a load and returns its `isCurrent` check: true until a later `begin()`. Each load checks it after
 * every `await` before touching shared state, so a slow earlier load cannot overwrite a newer one.
 */
export const createLoadSequence = () => {
  let latest = 0;
  return {
    begin: (): (() => boolean) => {
      const mine = ++latest;
      return () => mine === latest;
    },
  };
};

// --- Pause ---------------------------------------------------------------------------------------------------

/** `complete` is a pause the player cannot toggle out of: only loading a level (Reload, Next, the dropdown) ends it. */
export type SessionPhase = 'playing' | 'paused' | 'complete';

export type PauseControl = {
  phase: () => SessionPhase;
  /** What the game loop reads each frame: true in both `paused` and `complete`. */
  isPaused: () => boolean;
  /** Escape. Pauses or resumes; does nothing on the complete screen. Returns the phase after. */
  toggle: () => SessionPhase;
  /** Pause if playing (the tab was hidden, a settings screen opened); any other phase is left as it is. */
  pause: () => SessionPhase;
  /** The level was finished. */
  complete: () => SessionPhase;
  /** A level (re)loaded, or Resume was pressed: back to playing. */
  resume: () => SessionPhase;
};

export const createPauseControl = (): PauseControl => {
  let phase: SessionPhase = 'playing';
  return {
    phase: () => phase,
    isPaused: () => phase !== 'playing',
    toggle: () => {
      if (phase !== 'complete') phase = phase === 'paused' ? 'playing' : 'paused';
      return phase;
    },
    pause: () => {
      if (phase === 'playing') phase = 'paused';
      return phase;
    },
    complete: () => { phase = 'complete'; return phase; },
    resume: () => { phase = 'playing'; return phase; },
  };
};

// --- Progress (localStorage) ---------------------------------------------------------------------------------

/** One finished run of a level, as the simulation counts it (`MissionResults`): ticks are 1/60 s. */
export type MissionResult = { ticks: number; respawns: number; collected: number; collectibles: number };

/**
 * The best of every finished run of a level, each field on its own: fastest time, fewest respawns, most collectibles
 * (not necessarily from the same run). `collectibles` is the level's total as of the latest run.
 */
export type LevelBest = MissionResult;

/**
 * What is remembered: finished levels, the active checkpoint of levels in progress, and the best results of finished
 * ones. All by manifest level id.
 */
export type Progress = {
  completed: string[];
  /** Level id -> index into that level's `checkpoints`. Absent: start from the spawn. */
  checkpoints: Record<string, number>;
  /** Level id -> best results. Absent: no finished run recorded (also every level finished before v2). */
  bests: Record<string, LevelBest>;
};

/** v2 added `bests`. A v1 value is read once, migrated to this key and removed (`loadProgress`). */
export const PROGRESS_KEY = 'bolts-and-volts:progress:v2';
export const LEGACY_PROGRESS_KEY_V1 = 'bolts-and-volts:progress:v1';

export const emptyProgress = (): Progress => ({ completed: [], checkpoints: {}, bests: {} });

/** Just enough of `Storage` for progress, so tests (and a blocked `localStorage`) can substitute. */
export type ProgressStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** `window.localStorage`, or null where it is unavailable or throws (blocked site data, some private windows). */
export const browserStorage = (): ProgressStorage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Anything unreadable (bad JSON, wrong shapes, bad entries) is dropped, never thrown: stale data must not stop the game. */
export const parseProgress = (raw: string | null): Progress => {
  if (!raw) return emptyProgress();
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return emptyProgress();
  }
  if (!isRecord(data)) return emptyProgress();
  const completed = Array.isArray(data.completed)
    ? [...new Set(data.completed.filter((id): id is string => typeof id === 'string' && id !== ''))]
    : [];
  const checkpoints: Record<string, number> = {};
  if (isRecord(data.checkpoints)) {
    for (const [id, index] of Object.entries(data.checkpoints)) {
      if (isCount(index)) checkpoints[id] = index;
    }
  }
  const bests: Record<string, LevelBest> = {};
  if (isRecord(data.bests)) {
    for (const [id, best] of Object.entries(data.bests)) {
      if (isMissionResult(best)) bests[id] = { ticks: best.ticks, respawns: best.respawns, collected: best.collected, collectibles: best.collectibles };
    }
  }
  return { completed, checkpoints, bests };
};

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

const isMissionResult = (value: unknown): value is MissionResult =>
  isRecord(value) && isCount(value.ticks) && isCount(value.respawns) && isCount(value.collected) && isCount(value.collectibles);

/**
 * Read progress. With no v2 value but a v1 one (`completed` + `checkpoints`), the v1 value is migrated: parsed (it
 * has no `bests`, so none are recorded), written under `PROGRESS_KEY` and its old key removed. Best effort: if that
 * write fails the v1 key is kept, so nothing is lost and the next load tries again.
 */
export const loadProgress = (storage: ProgressStorage | null): Progress => {
  try {
    const raw = storage?.getItem(PROGRESS_KEY) ?? null;
    if (raw !== null || !storage) return parseProgress(raw);
    const legacy = storage.getItem(LEGACY_PROGRESS_KEY_V1);
    if (legacy === null) return emptyProgress();
    const migrated = parseProgress(legacy);
    if (saveProgress(storage, migrated)) storage.removeItem(LEGACY_PROGRESS_KEY_V1);
    return migrated;
  } catch {
    return emptyProgress();
  }
};

/** Best effort: a full or blocked store loses progress, not the game. Returns whether it was written. */
export const saveProgress = (storage: ProgressStorage | null, progress: Progress): boolean => {
  try {
    storage?.setItem(PROGRESS_KEY, JSON.stringify(progress));
    return storage !== null;
  } catch {
    return false;
  }
};

/** The control that clears the key (and a v1 value that was never migrated). */
export const clearProgress = (storage: ProgressStorage | null): void => {
  try {
    storage?.removeItem(PROGRESS_KEY);
    storage?.removeItem(LEGACY_PROGRESS_KEY_V1);
  } catch {
    // Nothing to clear if the store cannot be reached.
  }
};

const withoutKey = (record: Record<string, number>, key: string): Record<string, number> =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

/** Merge one run into the previous best, field by field. */
export const bestOf = (previous: LevelBest | undefined, run: MissionResult): LevelBest => previous
  ? {
    ticks: Math.min(previous.ticks, run.ticks),
    respawns: Math.min(previous.respawns, run.respawns),
    collected: Math.max(previous.collected, run.collected),
    collectibles: run.collectibles,
  }
  : { ...run };

/**
 * A finished level is done: it is marked, its checkpoint is forgotten so the next visit starts at the spawn, and the
 * run (when given) is merged into its best. Returns a new object (the argument is not changed).
 */
export const withCompleted = (progress: Progress, levelId: string, run?: MissionResult): Progress => ({
  completed: progress.completed.includes(levelId) ? progress.completed : [...progress.completed, levelId],
  checkpoints: withoutKey(progress.checkpoints, levelId),
  bests: run ? { ...progress.bests, [levelId]: bestOf(progress.bests[levelId], run) } : progress.bests,
});

/** Remember checkpoint `index` for `levelId`, or forget it with `undefined`. Returns a new object. */
export const withCheckpoint = (progress: Progress, levelId: string, index: number | undefined): Progress => {
  const rest = withoutKey(progress.checkpoints, levelId);
  return { ...progress, checkpoints: index === undefined ? rest : { ...rest, [levelId]: index } };
};

/** `ticks` (1/60 s) as `m:ss.cc`. */
export const formatMissionTime = (ticks: number): string => {
  const hundredths = Math.round((ticks * 100) / 60);
  const minutes = Math.floor(hundredths / 6000);
  const seconds = Math.floor((hundredths % 6000) / 100);
  const rest = hundredths % 100;
  return `${minutes}:${String(seconds).padStart(2, '0')}.${String(rest).padStart(2, '0')}`;
};

/** Ids that are not in the manifest (a level removed or renamed since) are ignored, not an error. */
export const isCompleted = (progress: Progress, levelId: string): boolean => progress.completed.includes(levelId);

export const completedCount = (levels: readonly LevelManifestEntry[], progress: Progress): number =>
  levels.filter((entry) => isCompleted(progress, entry.id)).length;

/** Where to start on boot: the first level not yet finished, else (all finished, or none) the first entry. */
export const startingLevel = (levels: readonly LevelManifestEntry[], progress: Progress): LevelManifestEntry | undefined =>
  levels.find((entry) => !isCompleted(progress, entry.id)) ?? levels[0];
