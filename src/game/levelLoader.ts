import { assetUrl } from '../lib/assetUrl';
import { DEFAULT_BACKGROUND_LAYER, isRecord, normalizeLevelData, type BackgroundLayerConfig, type CoreLevel, type DecorConfig, type DialogueLine } from '../lib/levelData';
import { resolveLevelEntry, resolveMusicUrl, type LevelManifestEntry } from '../lib/levelManifest';
import { reportLevelIssues, summarizeLevelIssues, validateLevel, type LevelIssueSummary } from '../lib/levelValidator';
import type { Game } from '../wasm/loader';
import { emptyDecorLayers, type BackgroundLayer, type DecorLayers } from '../gl/scene';
import type { SceneAssets } from './loop';
import { createLoadSequence, withCheckpoint, type Progress } from './session';

/**
 * Loading a level: fetch its JSON, validate (report only), normalize, hand it to the simulation, restore or forget the
 * saved checkpoint, and swap the scene geometry and textures. No React and no DOM, so it is unit-tested with fakes
 * (tests/unit/levelLoader.test.ts); `GameCanvas` wires the callbacks to its state.
 */

export type LevelMetadata = {
  id: string;
  name: string;
  description: string;
  author: string;
};

export type LevelLoadOptions = {
  /** Append `?ts=...` so an edited level file is fetched again (R, Reload). */
  cacheBust?: boolean;
  /** Begin from the spawn and forget the saved checkpoint (R, Reload, Reset progress). */
  restart?: boolean;
};

type JsonResponse = { ok: boolean; status: number; json(): Promise<unknown> };

export type LevelLoaderDeps = {
  fetch: (url: string) => Promise<JsonResponse>;
  /** Hand the level to the simulation (`loadSimLevel`); false when the module refuses it. */
  loadLevel: (level: CoreLevel) => boolean;
  game: Pick<Game, 'restoreCheckpoint'>;
  /** The manifest's levels, read at the start of each load. */
  levels: () => LevelManifestEntry[];
  /** Mutated in place: geometry right after `loadLevel`, textures once they are loaded. */
  assets: SceneAssets;
  loadBackgroundLayers: (configs: BackgroundLayerConfig[]) => Promise<BackgroundLayer[]>;
  loadDecorLayers: (configs: DecorConfig[]) => Promise<DecorLayers>;
  progress: () => Progress;
  saveProgress: (progress: Progress) => void;
  playMusic: (url: string) => void;
  /** True once the owner is torn down: nothing more is written. */
  disposed: () => boolean;
  /** A load started for this level (the level select shows it at once). */
  onTarget: (levelId: string) => void;
  /** The simulation now holds this level (goals and checkpoints are credited to it). */
  onSimLevel: (levelId: string) => void;
  /**
   * The run starts here: the level is loaded, and the saved checkpoint (if any) restored on top of it. `checkpoint` is
   * the index the run resumes from, or null for the spawn. Where a recording (and a ghost) begins.
   */
  onSimLoaded?: (start: { levelId: string; level: CoreLevel; checkpoint: number | null }) => void;
  /** The level's dialogue lines, index-aligned with the boxes the simulation reports (`setDialogueCallback`). */
  onDialogue: (lines: DialogueLine[]) => void;
  onIssues: (issues: LevelIssueSummary | null) => void;
  onMetadata: (metadata: LevelMetadata) => void;
  now?: () => number;
};

/**
 * Returns `load`. Loads can overlap (a level picked while an earlier one is still being fetched): each checks that it
 * is still the latest after every await and quits when a later load has started, so a slow one cannot overwrite the
 * newer level's backgrounds and metadata. `load` resolves true when it was still the latest at the end.
 */
export const createLevelLoader = (deps: LevelLoaderDeps) => {
  const loads = createLoadSequence();
  const now = deps.now ?? Date.now;

  const setTextures = (backgroundLayers: BackgroundLayer[], decorLayers: DecorLayers) => {
    deps.assets.backgroundLayers = backgroundLayers;
    deps.assets.decorLayers = decorLayers;
  };

  const forgetCheckpoint = (levelId: string) => deps.saveProgress(withCheckpoint(deps.progress(), levelId, undefined));

  /**
   * The work after the level JSON is in hand: validate (report only), normalize, hand it to the simulation, resume the
   * saved checkpoint, swap the scene geometry and textures, report the metadata.
   */
  const begin = (target: LevelManifestEntry, levelUrl: string) => {
    const isCurrent = loads.begin();
    const stale = () => !isCurrent() || deps.disposed();
    deps.onTarget(target.id);
    const levelLabel = `${target.id} (${target.file})`;
    const manifestMetadata: LevelMetadata = {
      id: target.id,
      name: target.name ?? target.id,
      description: target.description ?? '',
      author: target.author ?? '',
    };
    const reportFailure = (message: string, detail?: unknown): void => {
      if (!isCurrent()) return;
      const full = `[level ${levelLabel}] ${message}`;
      if (detail === undefined) console.error(full); else console.error(full, detail);
      deps.onIssues({ errors: 1, warnings: 0, first: full });
    };
    // No `loadLevel`: the game keeps its previous level, and the assets keep its geometry.
    const fallBack = async (): Promise<boolean> => {
      const background = await deps.loadBackgroundLayers([DEFAULT_BACKGROUND_LAYER]);
      if (stale()) return false;
      setTextures(background, emptyDecorLayers());
      deps.onMetadata(manifestMetadata);
      return true;
    };
    const fail = (error: unknown): Promise<boolean> | boolean => {
      if (stale()) return false;
      reportFailure('Error loading level (invalid JSON syntax, or a background texture failed to load). Falling back to the default background.', error);
      return fallBack();
    };

    const apply = async (levelObj: unknown, restart: boolean): Promise<boolean> => {
      // Validation only reports; the lenient normalizer still decides what loads.
      const issues = validateLevel(levelObj);
      reportLevelIssues(levelLabel, issues);
      deps.onIssues(issues.length > 0 ? summarizeLevelIssues(levelLabel, issues) : null);
      const normalized = normalizeLevelData(levelObj);
      const { coreLevel } = normalized;
      const { game, assets } = deps;
      if (!deps.loadLevel(coreLevel)) throw new Error('the simulation refused the level: main.wasm and the scripts are of different builds');
      deps.onSimLevel(target.id);
      deps.onDialogue(normalized.dialogue);
      deps.playMusic(resolveMusicUrl(target));
      // loadLevel is a pure reset (spawn, nothing reached). Resume a saved checkpoint on top of it, unless this is a
      // restart, or the level no longer has that checkpoint (edited): then forget it.
      const savedCheckpoint = deps.progress().checkpoints[target.id];
      let resumedFrom: number | null = null;
      if (savedCheckpoint !== undefined) {
        if (restart || !game.restoreCheckpoint(savedCheckpoint)) forgetCheckpoint(target.id);
        else resumedFrom = savedCheckpoint;
      }
      deps.onSimLoaded?.({ levelId: target.id, level: coreLevel, checkpoint: resumedFrom });
      // Same tick as loadLevel: the snapshot does not carry geometry, so these are what gets drawn.
      assets.platforms = coreLevel.platforms;
      assets.platformVisualFlags = normalized.platformVisualFlags;
      assets.goals = coreLevel.goals ?? [];
      assets.launchers = coreLevel.launchers ?? [];
      const backgroundLayers = await deps.loadBackgroundLayers(normalized.backgroundLayers);
      const decorLayers = await deps.loadDecorLayers(normalized.decor);
      if (stale()) return false;
      setTextures(backgroundLayers, decorLayers);
      deps.onMetadata({
        id: target.id,
        name: coreLevel.name?.trim() || target.name || target.id,
        description: coreLevel.description?.trim() || target.description || '',
        author: isRecord(levelObj) && typeof levelObj.author === 'string' ? levelObj.author : (target.author ?? ''),
      });
      return true;
    };

    return { stale, levelUrl, reportFailure, fallBack, fail, apply };
  };

  const load = async (targetLevelId?: string, options: LevelLoadOptions = {}): Promise<boolean> => {
    const { cacheBust = false, restart = false } = options;
    const target = resolveLevelEntry(deps.levels(), targetLevelId);
    const baseUrl = assetUrl(`levels/${target.file}`);
    const run = begin(target, cacheBust ? `${baseUrl}?ts=${now()}` : baseUrl);
    try {
      const response = await deps.fetch(run.levelUrl);
      if (run.stale()) return false;
      if (!response.ok) {
        run.reportFailure(`Failed to fetch ${run.levelUrl}: HTTP ${response.status}. Loading default background and no level data.`);
        return await run.fallBack();
      }
      const levelObj = await response.json();
      if (run.stale()) return false;
      return await run.apply(levelObj, restart);
    } catch (error) {
      return run.fail(error);
    }
  };

  /**
   * Load a level that is not a manifest file (the editor's draft, a shared link): `entry` names it (its `file` only
   * labels messages). It goes through the same validation and normalization as a file, and the same latest-wins rule.
   */
  const loadData = async (levelObj: unknown, entry: LevelManifestEntry): Promise<boolean> => {
    const run = begin(entry, entry.file);
    try {
      return await run.apply(levelObj, true);
    } catch (error) {
      return run.fail(error);
    }
  };

  return { load, loadData };
};
