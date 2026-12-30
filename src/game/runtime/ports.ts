/**
 * What `GameRuntime` needs from the outside world. `browserPorts.ts` supplies the real ones; tests pass fakes
 * (tests/unit/runtimeFakes.ts).
 */
import type { AudioManager } from '../../audio/AudioManager';
import type { Renderer } from '../../gl/renderer';
import type { CanvasSize } from '../../lib/canvasSize';
import type { Game } from '../../wasm/loader';
import type { Actions } from '../actions';
import type { Bindings } from '../bindings';
import type { E2eHook } from '../e2eHook';
import type { GameLoopOptions, LoopRenderer } from '../loop';
import type { ProgressStorage } from '../session';

/** The part of the embind `Game` the app uses. */
export type GamePort = Pick<Game,
  | 'loadLevel' | 'restoreCheckpoint' | 'getLevelName' | 'getLevelDescription'
  | 'handleInput' | 'update' | 'captureFrame' | 'framePtr'
  | 'setSoundCallback' | 'setLevelCompleteCallback' | 'setCheckpointCallback' | 'setDialogueCallback'
  | 'delete'
>;

/** The loaded WASM module. `HEAPF32` is replaced when memory grows: read it fresh every time. */
export type ModulePort = { readonly HEAPF32: Float32Array; Game: new () => GamePort };

export type RendererPort = LoopRenderer & Pick<Renderer, 'resize' | 'loadTexture' | 'loadEntityAtlas' | 'getCullStats' | 'dispose'>;

export type AudioPort = Pick<AudioManager, 'setVolume' | 'playSfx' | 'loadSfxBank' | 'playMusic' | 'resumeContext' | 'dispose'>;

/** Saved progress, replays and bindings; null where storage is blocked. */
export type StoragePort = ProgressStorage;

export type Clock = { now(): number };

/** The keyboard and gamepads, pressing the runtime's `Actions`. */
export type DevicesPort = {
  /** Gamepads cannot push: called once per frame. */
  poll(): void;
  /** Let go of whatever a pad holds (the tab was hidden). */
  releaseGamepads(): void;
  dispose(): void;
};

/** The page around the canvas. Each `on...` returns the way to stop listening. */
export type PagePort = {
  search(): string;
  hash(): string;
  reload(): void;
  /** The tab was hidden (another tab, a locked phone, a minimised app). */
  onHidden(listener: () => void): () => void;
  onHashChange(listener: () => void): () => void;
  observeCanvasSize(canvas: HTMLCanvasElement, onSize: (size: CanvasSize) => void): () => void;
  /** `window.__bv`, the `?e2e` test seam; null removes it. */
  setTestHook(hook: E2eHook | null): void;
};

export type FetchPort = (url: string) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;

export type RuntimePorts = {
  loadModule(): Promise<ModulePort>;
  createRenderer(canvas: HTMLCanvasElement): RendererPort;
  createAudio(): AudioPort;
  createDevices(actions: Actions, bindings: () => Bindings): DevicesPort;
  startLoop(options: GameLoopOptions): () => void;
  fetch: FetchPort;
  storage: StoragePort | null;
  clock: Clock;
  page: PagePort;
};
