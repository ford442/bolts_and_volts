import type { BackgroundLayer, DecorLayers, Scene } from '../gl/scene';
import type { BackgroundLayerConfig, DecorConfig } from '../lib/levelData';
import type { LevelManifestEntry } from '../lib/levelManifest';
import type { ShellAction } from './actions';
import type { ModulePort } from './runtime/ports';
import type { MissionResult } from './session';
import type { FrameState } from './snapshot';

/**
 * What the game runtime offers the level editor (src/editor, loaded only at `?edit`). Kept to types and a handful of
 * calls so the game bundle stays the size it was: the editor draws through `setDecorator`, and plays its draft in the
 * live game with `playtest`.
 */

/** `edit`: the simulation stands still and the editor draws its draft. `playtest`: the live game plays the draft. */
export type EditorMode = 'edit' | 'playtest';

/** The level id the simulation holds while a draft is playtested (never saved as progress or a best run). */
export const EDITOR_LEVEL_ID = 'editor-draft';

/** What the runtime tells the editor. */
export type EditorListener = {
  /** Pause (Esc) or restart (R), from any device, while the editor is open: the game does not act on them. */
  onShellAction(action: ShellAction): void;
  /** The playtest reached a goal (the simulation stops there until the editor acts). */
  onPlaytestComplete(run: MissionResult): void;
};

export type EditorHost = {
  /** For headless runs (the launcher arc preview) in a `Game` of the editor's own. */
  module: ModulePort;
  canvas: HTMLCanvasElement;
  levels(): LevelManifestEntry[];
  /** A manifest level's JSON as served (not validated). Rejects when it cannot be fetched or parsed. */
  fetchLevel(levelId: string): Promise<unknown>;
  loadBackgroundLayers(configs: BackgroundLayerConfig[]): Promise<BackgroundLayer[]>;
  loadDecorLayers(configs: DecorConfig[]): Promise<DecorLayers>;
  /** Called every frame just before drawing, with the scene to change (null: draw the game as it is). */
  setDecorator(decorate: ((scene: Scene, frame: FrameState) => void) | null): void;
  setListener(listener: EditorListener | null): void;
  setMode(mode: EditorMode): void;
  /**
   * Load `level` (any level JSON; it is validated and normalized like a file) into the live game and play it. Resolves
   * false when a later load replaced it.
   */
  playtest(level: unknown, name: string): Promise<boolean>;
};
