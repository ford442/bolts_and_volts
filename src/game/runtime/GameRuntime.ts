/**
 * The game behind the React shell: the WASM module and `Game`, the renderer and its textures, the level loader, saved
 * progress and replays, audio and the game loop. No React: the shell subscribes to the state and calls `controls`.
 * The state changes only on the rare transitions listed in `GameRuntimeState`; the per-frame work is in the loop.
 *
 * One `GameRuntime` lives as long as the component. `start` brings the game up on a canvas and returns the way to tear
 * it down; it may be called again after that (React StrictMode mounts twice).
 */
import { loadSfxTable } from '../../audio/sfxTable';
import { emptyDecorLayers, type Scene } from '../../gl/scene';
import { assetUrl } from '../../lib/assetUrl';
import type { CanvasSize } from '../../lib/canvasSize';
import { formatCullStats } from '../../lib/culling';
import { readShareCode } from '../../lib/editMode';
import { DEFAULT_PLATFORMS, normalizeLevelData, type CoreLevel, type DialogueLine } from '../../lib/levelData';
import { DEFAULT_LEVELS, normalizeLevelManifest, resolveLevelEntry, type LevelManifestEntry } from '../../lib/levelManifest';
import { createAbilityHudWriter } from '../abilityHud';
import { Actions, type ShellAction } from '../actions';
import { loadBindings, saveBindings } from '../bindings';
import { E2eControl, e2eRequested, type E2eHook } from '../e2eHook';
import { EDITOR_LEVEL_ID, type EditorHost, type EditorListener } from '../editorHost';
import { Ghost } from '../ghost';
import { createLevelAssetLoader } from '../levelAssets';
import { createLevelLoader, type LevelLoadOptions } from '../levelLoader';
import type { SceneAssets } from '../loop';
import { decodeReplay, encodeReplay, isFullRun, isReplayable, levelHash, replayProblem, ReplayRecorder } from '../replay';
import { importReplay as importReplayCode, type ImportOutcome } from '../replayImport';
import {
  clearReplayStore, emptyReplayStore, ghostSource, loadReplayStore, saveReplayStore, withBestReplay, withGhostMode, withImportedReplay,
  type ReplayStore,
} from '../replayStore';
import {
  clearProgress, completedCount, emptyProgress, loadProgress, resolveNextLevel, saveProgress, startingLevel, withCheckpoint,
  withCompleted, type MissionResult, type Progress,
} from '../session';
import type { FrameState } from '../snapshot';
import type { AudioPort, DevicesPort, GamePort, ModulePort, RendererPort, RuntimePorts } from './ports';
import { initialSession, isSimPaused, routeShellAction, sessionView, transition, type SessionEvent, type SessionState } from './sessionMachine';
import { createStore, type Store } from './store';
import type { CompletedReplay, GameRuntimeControls, GameRuntimeState, RuntimeSurface } from './types';

const WAZZY_SPRITESHEET_URL = './wazzy_spritesheet.png';
const PLATFORM_TEXTURE_URL = './platform.png';
export const INITIAL_VOLUME = 0.5;
/** Shared levels play under this id. */
export const SHARED_LEVEL_ID = 'shared-level';

/** A level that is not a manifest file: the editor's draft, or one opened from a link. Never saved as progress. */
type CustomLevel = { id: string; name: string; level: unknown };

/** One `start`: everything that dies with its teardown. */
type Mount = {
  disposed: boolean;
  readonly surface: RuntimeSurface;
  readonly audio: AudioPort;
  readonly devices: DevicesPort;
  /** `?e2e` only: the real-WASM test lane's seam (src/game/e2eHook.ts). Frozen until a test plays something. */
  readonly e2e: E2eControl | null;
  game: GamePort | null;
  renderer: RendererPort | null;
  ghost: Ghost | null;
  stopLoop: (() => void) | null;
  /** The observer only records the latest size; the loop applies it right before drawing. */
  pendingSize: CanvasSize | null;
  // Set during boot: until then level switches and imports do nothing.
  load: ((levelId?: string, options?: LevelLoadOptions) => Promise<boolean>) | null;
  loadData: ((level: unknown, entry: LevelManifestEntry) => Promise<boolean>) | null;
  importReplay: ((text: string) => Promise<ImportOutcome>) | null;
};

export class GameRuntime {
  /** One input layer for the page's life: the devices press its actions, the loop polls it. */
  readonly actions = new Actions();
  readonly controls: GameRuntimeControls;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getState: () => GameRuntimeState;

  private readonly ports: RuntimePorts;
  private readonly editMode: boolean;
  private readonly store: Store<GameRuntimeState>;
  private session: SessionState;
  private mount: Mount | null = null;
  private progress: Progress = emptyProgress();
  /** The level the simulation holds: a goal or checkpoint is credited to it even while another one is being fetched. */
  private simLevelId = DEFAULT_LEVELS[0].id;
  /** The non-manifest level the simulation holds or is loading, if any. */
  private custom: CustomLevel | null = null;
  private dialogueLines: DialogueLine[] = [];
  private dialogueKey = 0;
  private readonly recorder = new ReplayRecorder();
  /** The finish time of the ghost racing the current run, if any. */
  private ghostTicks: number | null = null;
  private editorListener: EditorListener | null = null;
  private decorate: ((scene: Scene, frame: FrameState) => void) | null = null;

  /** `editMode` (`?edit`): start in the level editor's edit mode. Nothing is created until `start`. */
  constructor(ports: RuntimePorts, options: { editMode?: boolean } = {}) {
    this.ports = ports;
    this.editMode = options.editMode ?? false;
    this.session = initialSession(this.editMode);
    this.store = createStore<GameRuntimeState>({
      ...sessionView(this.session),
      boot: { phase: 'loading' },
      audioStatus: { pending: true, failed: [] },
      levels: DEFAULT_LEVELS,
      currentLevelId: DEFAULT_LEVELS[0].id,
      metadata: {
        id: DEFAULT_LEVELS[0].id,
        name: DEFAULT_LEVELS[0].name ?? DEFAULT_LEVELS[0].id,
        description: '',
        author: '',
      },
      issues: null,
      finishedCount: 0,
      volume: INITIAL_VOLUME,
      completedRun: null,
      dialogue: null,
      bindings: loadBindings(ports.storage),
      replays: loadReplayStore(ports.storage),
      customLevel: null,
      notice: null,
      editorHost: null,
    });
    this.subscribe = this.store.subscribe;
    this.getState = this.store.getState;
    this.controls = this.createControls();
  }

  /** Bring the game up on `surface`. Returns the teardown. */
  start(surface: RuntimeSurface): () => void {
    const { page } = this.ports;
    const audio = this.ports.createAudio();
    audio.setVolume(this.getState().volume);
    const devices = this.ports.createDevices(this.actions, () => this.getState().bindings);
    const mount: Mount = {
      disposed: false,
      surface,
      audio,
      devices,
      e2e: e2eRequested(page.search()) ? new E2eControl() : null,
      game: null,
      renderer: null,
      ghost: null,
      stopLoop: null,
      pendingSize: null,
      load: null,
      loadData: null,
      importReplay: null,
    };
    this.mount = mount;

    // Pause and restart come from any device (keyboard, pad, touch) as actions.
    const stopShellActions = this.actions.onShellAction((action) => this.onShellAction(action));
    // A hidden tab pauses a game in progress, and a pad is let go of.
    const stopHidden = page.onHidden(() => {
      this.controls.pauseIfPlaying();
      devices.releaseGamepads();
    });
    // A share link pasted over the open game only changes the fragment, which reloads nothing: start over, as a fresh
    // visit to the link would (an editor draft is autosaved).
    let shareCodeShown = readShareCode(page.hash());
    const stopHash = page.onHashChange(() => {
      const code = readShareCode(page.hash());
      if (code && code !== shareCodeShown) page.reload();
      shareCodeShown = code;
    });
    // Resizing a canvas clears it, so doing that from the observer callback (after rAF) would present a blank frame.
    const stopObservingSize = page.observeCanvasSize(surface.canvas, (size) => { mount.pendingSize = size; });

    this.boot(mount).catch((error: unknown) => {
      console.error('Failed to initialize game:', error);
      if (!mount.disposed) this.store.update({ boot: { phase: 'error', message: error instanceof Error ? error.message : String(error) } });
    });

    return () => {
      mount.disposed = true;
      stopObservingSize();
      if (mount.e2e) page.setTestHook(null);
      mount.stopLoop?.();
      mount.renderer?.dispose();
      stopShellActions();
      stopHidden();
      stopHash();
      devices.dispose();
      mount.ghost?.dispose();
      audio.dispose();
      if (this.mount === mount) this.mount = null;
      this.decorate = null;
      this.editorListener = null;
      mount.game?.delete();
    };
  }

  /** The one way the session changes: run the machine, then publish what it shows together with `patch`. */
  private dispatch(event: SessionEvent, patch: Partial<GameRuntimeState> = {}): void {
    this.session = transition(this.session, event);
    this.store.update({ ...patch, ...sessionView(this.session) });
  }

  private onShellAction(action: ShellAction): void {
    switch (routeShellAction(this.session, action)) {
      case 'editor': this.editorListener?.onShellAction(action); break;
      case 'close-settings': this.controls.closeSettings(); break;
      case 'toggle-pause': this.controls.togglePause(); break;
      case 'restart': this.controls.restart(); break;
      case 'ignore': break;
    }
  }

  private async boot(mount: Mount): Promise<void> {
    const { ports } = this;
    const { audio, e2e, surface } = mount;
    // Sounds load beside everything else instead of ahead of it: a slow or missing one never delays the first
    // frame, and `loadSfxBank` never rejects. Names that failed are shown (and stay silent in play).
    void loadSfxTable(assetUrl('audio/sfx.json'), assetUrl('audio/'), ports.fetch)
      .then(async ({ table, failed: dropped }) => {
        const { failed } = await audio.loadSfxBank(table.sounds);
        if (!mount.disposed) this.store.update({ audioStatus: { pending: false, failed: [...dropped, ...failed] } });
      });

    const module = await ports.loadModule();
    if (mount.disposed) return;
    const game = new module.Game();
    mount.game = game;
    game.setSoundCallback((soundName: string) => audio.playSfx(soundName));
    this.progress = loadProgress(ports.storage);
    // A second game for the ghost: raced from tick 0 of the same level, drawn pale beside the live dogs.
    const ghost = new Ghost(module);
    mount.ghost = ghost;
    game.setLevelCompleteCallback((results) => {
      e2e?.onComplete(results);
      this.onLevelComplete({ ...results });
    });
    game.setCheckpointCallback((index) => {
      if (!this.custom) this.remember(withCheckpoint(this.progress, this.simLevelId, index));
    });
    // Fires once per box per load (the sim's rule); only this, never a frame, changes the state.
    game.setDialogueCallback((index) => {
      const line = this.dialogueLines[index];
      if (line) this.store.update({ dialogue: { ...line, key: ++this.dialogueKey } });
    });

    // Handles webglcontextlost/restored itself: the loop pauses on loss and resumes once textures are back.
    const renderer = ports.createRenderer(surface.canvas);
    mount.renderer = renderer;
    const applyPendingSize = () => {
      if (!mount.pendingSize) return;
      renderer.resize(mount.pendingSize);
      mount.pendingSize = null;
    };
    applyPendingSize();
    const [playerTexture, platformTexture] = await Promise.all([
      renderer.loadTexture(WAZZY_SPRITESHEET_URL),
      // Tiled along each platform (REPEAT), see platformTiles in gl/sprites.ts.
      renderer.loadTexture(PLATFORM_TEXTURE_URL, { repeat: true }),
      renderer.loadEntityAtlas(),
    ]);
    if (mount.disposed) return;
    // Geometry starts as the level a new Game holds (Game.cpp defaultLevel) and changes only with loadLevel.
    const assets: SceneAssets = {
      playerTexture,
      platformTexture,
      backgroundLayers: [],
      decorLayers: emptyDecorLayers(),
      // Own copies: the loop writes mover positions into these objects (the default level has none, but still).
      platforms: DEFAULT_PLATFORMS.map((p) => ({ position: { ...p.position }, size: { ...p.size } })),
      platformVisualFlags: [],
      goals: [],
      launchers: [],
    };
    const { loadBackgroundLayers, loadDecorLayers } = createLevelAssetLoader(renderer, () => `[level ${this.getState().currentLevelId}]`);
    const { load, loadData } = createLevelLoader({
      fetch: ports.fetch,
      game,
      levels: () => this.getState().levels,
      assets,
      loadBackgroundLayers,
      loadDecorLayers,
      progress: () => this.progress,
      saveProgress: (progress) => this.remember(progress),
      playMusic: (url) => void audio.playMusic(url),
      disposed: () => mount.disposed,
      now: () => ports.clock.now(),
      onTarget: (levelId) => this.store.update({ currentLevelId: levelId }),
      onSimLevel: (levelId) => {
        this.simLevelId = levelId;
        this.store.update({ completedRun: null });
      },
      onSimLoaded: ({ levelId, level, checkpoint }) => this.beginRun(ghost, levelId, level, checkpoint),
      onDialogue: (lines) => {
        this.dialogueLines = lines;
        this.store.update({ dialogue: null });
      },
      onIssues: (issues) => this.store.update({ issues }),
      onMetadata: (metadata) => this.store.update({ metadata }),
    });

    const levels = await this.loadManifest();
    if (mount.disposed) return;
    this.store.update({ levels, finishedCount: completedCount(levels, this.progress) });
    mount.loadData = loadData;
    const sharedLoaded = await this.loadSharedLevel(mount);
    if (mount.disposed) return;
    // Boot where the player left off: the first level not yet finished (the first entry when all are).
    if (!sharedLoaded) {
      this.setCustom(null);
      await load(startingLevel(this.getState().levels, this.progress)?.id);
    }
    if (mount.disposed) return;
    // Import a pasted replay code: played in a scratch game, kept only if it finishes the level.
    mount.importReplay = (text) => importReplayCode(text, {
      levels: this.getState().levels,
      loadLevel: (entry) => this.fetchCoreLevel(entry),
      createGame: () => new module.Game(),
      release: (scratch) => (scratch as GamePort).delete(),
    });
    mount.load = load;

    // Ability overlay: markup is rendered once, the loop fills it in (no React state per frame).
    const abilityHud = surface.abilityHud();
    const writeAbilityHud = abilityHud ? createAbilityHudWriter(abilityHud) : null;
    mount.stopLoop = ports.startLoop({
      module,
      game,
      renderer,
      input: e2e ? e2e.wrap(this.actions) : this.actions,
      assets,
      paused: () => isSimPaused(this.session) || (e2e?.frozen ?? false),
      beforeFrame: applyPendingSize,
      pollInputs: () => mount.devices.poll(),
      beforeTick: (bits) => this.recorder.push(bits),
      ghost,
      overlay: (frame) => surface.authoringOverlay(frame),
      cullDebug: () => surface.cullDebug(),
      decorate: (scene, frame) => this.decorate?.(scene, frame),
      afterDraw: (frame) => {
        writeAbilityHud?.(frame);
        const cullReadout = surface.cullReadout();
        if (surface.cullDebug() && cullReadout) {
          const text = formatCullStats(renderer.getCullStats());
          if (cullReadout.textContent !== text) cullReadout.textContent = text;
        }
      },
    });
    if (this.editMode) {
      this.store.update({
        editorHost: this.createEditorHost(module, surface.canvas, { loadBackgroundLayers, loadDecorLayers }),
      });
    }
    if (e2e) ports.page.setTestHook(this.createTestHook(e2e, load));
    this.store.update({ boot: { phase: 'ready' } });
  }

  /** A shared level link (`#level=...`) plays that level; the editor (`?edit`) opens it itself. */
  private async loadSharedLevel(mount: Mount): Promise<boolean> {
    const shareCode = this.editMode ? null : readShareCode(this.ports.page.hash());
    if (!shareCode) return false;
    const { decodeLevelShare } = await import('../../lib/levelShare');
    const shared = await decodeLevelShare(shareCode);
    if (mount.disposed || !mount.loadData) return false;
    if (!shared.ok) {
      this.store.update({ notice: `Could not open the shared level: ${shared.error}` });
      return false;
    }
    const name = shared.level.name?.trim() || 'Shared level';
    this.setCustom({ id: SHARED_LEVEL_ID, name, level: shared.level });
    const loaded = await mount.loadData(shared.level, { id: SHARED_LEVEL_ID, file: 'shared link', name });
    if (shared.warnings.length > 0) this.store.update({ notice: shared.warnings.join(' ') });
    return loaded;
  }

  /** The level manifest, or the built-in list when it is missing or unreadable. */
  private async loadManifest(): Promise<LevelManifestEntry[]> {
    try {
      const response = await this.ports.fetch(assetUrl('levels/manifest.json'));
      if (!response.ok) return DEFAULT_LEVELS;
      return normalizeLevelManifest(await response.json());
    } catch (error) {
      console.warn('Error loading level manifest, using default:', error);
      return DEFAULT_LEVELS;
    }
  }

  private async fetchCoreLevel(entry: LevelManifestEntry): Promise<CoreLevel | null> {
    try {
      const response = await this.ports.fetch(assetUrl(`levels/${entry.file}`));
      return response.ok ? normalizeLevelData(await response.json()).coreLevel : null;
    } catch {
      return null;
    }
  }

  private remember(progress: Progress): void {
    this.progress = progress;
    saveProgress(this.ports.storage, progress);
  }

  /** A run starts: the simulation holds `level`, at `checkpoint` (null: the spawn). Start recording and racing. */
  private beginRun(ghost: Ghost, levelId: string, level: CoreLevel, checkpoint: number | null): void {
    // A press made before the load is not played into the new level (a key held through it stays held).
    this.actions.discard();
    this.dispatch({ type: 'sim-loaded' });
    ghost.stop();
    this.ghostTicks = null;
    // Custom levels are neither recorded nor raced.
    const hash = this.custom?.id !== levelId && isReplayable(level) ? levelHash(level) : null;
    if (!hash) {
      this.recorder.clear();
      return;
    }
    this.recorder.begin({ levelId, levelHash: hash, checkpoint });
    // Race the stored replay the player chose, when it is of this very level and this version, and the run starts at
    // the spawn (a ghost shares the live run's clock).
    const source = ghostSource(this.getState().replays, levelId);
    const decoded = source ? decodeReplay(source.code) : null;
    if (source && decoded?.ok && checkpoint === null && replayProblem(decoded.replay, { levelId, levelHash: hash }) === null) {
      if (ghost.start(level, decoded.replay)) this.ghostTicks = source.ticks;
    }
  }

  private onLevelComplete(run: MissionResult): void {
    if (this.session.mode === 'playtest') {
      // The editor shows the result; the simulation waits where it finished.
      this.dispatch({ type: 'goal-reached' });
      this.editorListener?.onPlaytestComplete(run);
      return;
    }
    if (this.custom) {
      // Not a manifest level: the results are shown, nothing is kept.
      this.recorder.clear();
      this.dispatch({ type: 'goal-reached' }, { completedRun: { run, best: run, previous: null, replay: null }, dialogue: null });
      return;
    }
    const levelId = this.simLevelId;
    const { levels } = this.getState();
    let { replays } = this.getState();
    const previous = this.progress.bests[levelId] ?? null;
    this.remember(withCompleted(this.progress, levelId, run));
    // The run's keys, up to and including this tick: kept as the level's best when it started at the spawn and is
    // faster than the stored one (the ghost of the next start), and offered as a code to copy either way.
    const replay = this.recorder.toReplay();
    this.recorder.clear();
    let completedReplay: CompletedReplay | null = null;
    if (replay) {
      const code = encodeReplay(replay);
      const offered = withBestReplay(replays, code, replay, run.ticks);
      if (offered.improved) {
        replays = offered.store;
        saveReplayStore(this.ports.storage, replays);
      }
      completedReplay = { code, full: isFullRun(replay), newBest: offered.improved, ghostTicks: this.ghostTicks };
    }
    const route = resolveNextLevel(levels, levelId);
    if (route.kind === 'end' && route.reason === 'unknown-next') {
      console.warn(`[manifest] level "${levelId}" has next "${levels.find((level) => level.id === levelId)?.next}", which is not in the manifest: the route ends there.`);
    }
    this.dispatch({ type: 'goal-reached' }, {
      replays,
      completedRun: { run, best: this.progress.bests[levelId], previous, replay: completedReplay },
      dialogue: null,
      finishedCount: completedCount(levels, this.progress),
    });
  }

  private setCustom(custom: CustomLevel | null): void {
    this.custom = custom;
    this.store.update({ customLevel: custom ? { id: custom.id, name: custom.name } : null });
  }

  /** A level object, from its start (a custom level has no saved checkpoint): a shared link, the editor's draft. */
  private loadCustom(custom: CustomLevel): Promise<boolean> {
    const loadData = this.mount?.loadData;
    if (!loadData) return Promise.resolve(false);
    this.setCustom(custom);
    return loadData(custom.level, { id: custom.id, file: custom.name, name: custom.name }).then((latest) => {
      if (latest) this.dispatch({ type: 'level-loaded' });
      return latest;
    });
  }

  private createEditorHost(
    module: ModulePort,
    canvas: HTMLCanvasElement,
    loaders: Pick<EditorHost, 'loadBackgroundLayers' | 'loadDecorLayers'>,
  ): EditorHost {
    return {
      module,
      canvas,
      levels: () => this.getState().levels,
      fetchLevel: async (levelId) => {
        const entry = resolveLevelEntry(this.getState().levels, levelId);
        if (entry.id !== levelId) throw new Error(`No level "${levelId}" in the manifest.`);
        const response = await this.ports.fetch(`${assetUrl(`levels/${entry.file}`)}?ts=${this.ports.clock.now()}`);
        if (!response.ok) throw new Error(`Failed to fetch ${entry.file}: HTTP ${response.status}`);
        return response.json();
      },
      ...loaders,
      setDecorator: (decorate) => { this.decorate = decorate; },
      setListener: (listener) => { this.editorListener = listener; },
      setMode: (mode) => this.dispatch({ type: 'editor-mode-set', mode }, mode === 'edit' ? { dialogue: null } : {}),
      playtest: (level, name) => {
        this.dispatch({ type: 'playtest-started' });
        return this.loadCustom({ id: EDITOR_LEVEL_ID, name, level });
      },
    };
  }

  private createTestHook(e2e: E2eControl, load: NonNullable<Mount['load']>): E2eHook {
    const loadFrozen = (levelId: string) => {
      e2e.frozen = true;
      return load(levelId, { restart: true });
    };
    return {
      ready: true,
      levels: () => this.getState().levels.map((level) => level.id),
      ticks: () => e2e.tickCount,
      load: async (levelId) => {
        const loaded = await loadFrozen(levelId);
        this.dispatch({ type: 'level-loaded' });
        return loaded;
      },
      freeze: (on) => { e2e.frozen = on; },
      play: async (levelId, code) => {
        if (!(await loadFrozen(levelId))) return { completed: false, ticks: 0, reason: `Level ${levelId} did not load.` };
        this.dispatch({ type: 'level-loaded' });
        return e2e.start(code);
      },
    };
  }

  private createControls(): GameRuntimeControls {
    const { storage } = this.ports;
    const keepReplays = (replays: ReplayStore) => {
      saveReplayStore(storage, replays);
      this.store.update({ replays });
    };
    const loadLevel = (levelId?: string, options?: LevelLoadOptions) => {
      const load = this.mount?.load;
      // Not under the settings screen: the load would resume the game behind it.
      if (!load || this.session.settings) return;
      this.setCustom(null);
      // A load that a newer one replaced leaves the pause alone: the newer one resumes when it lands.
      load(levelId, options).then(
        (latest) => { if (latest) this.dispatch({ type: 'level-loaded' }); },
        (error) => console.warn('Failed to reload level:', error),
      );
    };
    return {
      loadLevel,
      restart: () => {
        if (this.custom) void this.loadCustom(this.custom);
        else loadLevel(this.getState().currentLevelId, { cacheBust: true, restart: true });
      },
      selectLevel: (index) => {
        const { levels } = this.getState();
        if (index >= 0 && index < levels.length) loadLevel(levels[index].id);
      },
      togglePause: () => this.dispatch({ type: 'pause-toggled' }),
      resume: () => this.dispatch({ type: 'resumed' }),
      isPaused: () => this.session.run !== 'playing',
      resetProgress: () => {
        clearProgress(storage);
        clearReplayStore(storage);
        this.progress = emptyProgress();
        this.store.update({ replays: emptyReplayStore(), finishedCount: 0 });
        loadLevel(this.getState().levels[0]?.id, { restart: true });
      },
      setVolume: (volume) => {
        this.store.update({ volume });
        this.mount?.audio.setVolume(volume);
      },
      resumeAudio: () => { void this.mount?.audio.resumeContext(); },
      dismissDialogue: () => this.store.update({ dialogue: null }),
      openSettings: () => this.dispatch({ type: 'settings-opened' }),
      closeSettings: () => this.dispatch({ type: 'settings-closed' }),
      pauseIfPlaying: () => this.dispatch({ type: 'tab-hidden' }),
      setBindings: (bindings) => {
        saveBindings(storage, bindings);
        this.store.update({ bindings });
      },
      setGhostMode: (mode) => keepReplays(withGhostMode(this.getState().replays, mode)),
      importReplay: async (text) => {
        const run = this.mount?.importReplay;
        if (!run) return { ok: false, error: 'The game is still loading.' };
        const outcome = await run(text);
        if (outcome.ok) keepReplays(withImportedReplay(this.getState().replays, outcome.code, outcome.replay, outcome.ticks));
        return outcome;
      },
      dismissNotice: () => this.store.update({ notice: null }),
    };
  }
}
