import { useEffect, useRef, useState, type RefObject } from 'react';
import { AudioManager } from '../audio/AudioManager';
import { loadSfxTable } from '../audio/sfxTable';
import { createAbilityHudWriter } from '../game/abilityHud';
import { Actions } from '../game/actions';
import { loadBindings, saveBindings, type Bindings } from '../game/bindings';
import { E2eControl, e2eRequested } from '../game/e2eHook';
import { EDITOR_LEVEL_ID, type EditorHost, type EditorListener, type EditorMode } from '../game/editorHost';
import { GamepadInput } from '../game/gamepad';
import { Ghost } from '../game/ghost';
import { createLevelAssetLoader } from '../game/levelAssets';
import { createLevelLoader, type LevelLoadOptions, type LevelMetadata } from '../game/levelLoader';
import { KeyboardInput } from '../game/input';
import { startGameLoop, type SceneAssets } from '../game/loop';
import {
  decodeReplay, encodeReplay, isFullRun, isReplayable, levelHash, ReplayRecorder, resolveReplay,
} from '../game/replay';
import { importReplay as importReplayCode, type ImportOutcome } from '../game/replayImport';
import {
  clearReplayStore, emptyReplayStore, ghostSource, loadReplayStore, migrateStoredReplays, saveReplayStore, withBestReplay, withGhostMode, withImportedReplay,
  type GhostMode, type ReplayStore,
} from '../game/replayStore';
import {
  browserStorage,
  clearProgress,
  completedCount,
  createPauseControl,
  emptyProgress,
  loadProgress,
  resolveNextLevel,
  saveProgress,
  startingLevel,
  withCheckpoint,
  withCompleted,
  type LevelBest,
  type MissionResult,
  type Progress,
  type SessionPhase,
} from '../game/session';
import { loadSimLevel } from '../game/simLevel';
import type { FrameState } from '../game/snapshot';
import { powerPreferenceFor, type GpuInfo } from '../gl/context';
import { Renderer } from '../gl/renderer';
import { emptyDecorLayers, type Scene } from '../gl/scene';
import { assetUrl } from '../lib/assetUrl';
import type { AuthoringOverlay } from '../lib/authoring';
import { observeCanvasSize, type CanvasSize } from '../lib/canvasSize';
import { formatCullStats } from '../lib/culling';
import { DEFAULT_PLATFORMS, normalizeLevelData, type CoreLevel, type DialogueLine } from '../lib/levelData';
import { readShareCode } from '../lib/editMode';
import { DEFAULT_LEVELS, normalizeLevelManifest, resolveLevelEntry, type LevelManifestEntry } from '../lib/levelManifest';
import type { LevelIssueSummary } from '../lib/levelValidator';
import { loadWasmModule, type Game } from '../wasm/loader';

import vertexShaderSource from '../gl/shaders/tex.vert.glsl?raw';
import fragmentShaderSource from '../gl/shaders/tex.frag.glsl?raw';
import backgroundFragmentSource from '../gl/shaders/background.frag.glsl?raw';
import backgroundVertexSource from '../gl/shaders/background.vert.glsl?raw';

const WAZZY_SPRITESHEET_URL = './wazzy_spritesheet.png';
const PLATFORM_TEXTURE_URL = './platform.png';
export const INITIAL_VOLUME = 0.5;

/** What the page is waiting on before the first frame: the WASM module, the textures and the first level. */
export type BootState = { phase: 'loading' } | { phase: 'ready' } | { phase: 'error'; message: string };
/** Sounds load beside the game, not before it: `failed` names those that never arrived (they stay silent). */
export type AudioStatus = { pending: boolean; failed: string[] };

/** Read every frame (through a ref), so they may change on any render. */
export type GameRuntimeOptions = {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  abilityHudRef: RefObject<HTMLDivElement | null>;
  cullReadoutRef: RefObject<HTMLDivElement | null>;
  /** The authoring overlay for this frame (and the place to update the authoring readout). */
  authoringOverlay: (frame: FrameState, canvas: HTMLCanvasElement, gpu: GpuInfo) => AuthoringOverlay | null;
  cullDebug: () => boolean;
  /** `?edit`: start in the level editor's edit mode (read once, at mount). */
  editMode?: boolean;
};

/** A level that is not a manifest file: the editor's draft, or one opened from a link. Never saved as progress. */
type CustomLevel = { id: string; name: string; level: unknown };

/** Shared levels play under this id. */
const SHARED_LEVEL_ID = 'shared-level';

/** The finished run's replay: its code to copy, whether it counts for the ghost, and how it compares. */
export type CompletedReplay = {
  code: string;
  /** Began at the spawn (a run resumed from a checkpoint is not comparable, so it is never kept as a best). */
  full: boolean;
  /** This run became the level's best replay (the ghost of the next start). */
  newBest: boolean;
  /** The finish time of the ghost that raced this run, if one did. */
  ghostTicks: number | null;
};

/** The finished run the complete screen shows, with the level's best after it was merged in. */
export type CompletedRun = { run: MissionResult; best: LevelBest; previous: LevelBest | null; replay: CompletedReplay | null };

/** The line on screen; `key` changes with every trigger, so the same line twice restarts its timer. */
export type ShownDialogue = DialogueLine & { key: number };

export type GameRuntimeState = {
  boot: BootState;
  audioStatus: AudioStatus;
  phase: SessionPhase;
  levels: LevelManifestEntry[];
  currentLevelId: string;
  metadata: LevelMetadata;
  issues: LevelIssueSummary | null;
  finishedCount: number;
  volume: number;
  /** Set when a level is finished, cleared by the next load. */
  completedRun: CompletedRun | null;
  dialogue: ShownDialogue | null;
  bindings: Bindings;
  /** Best and imported replays and which one the ghost shows. */
  replays: ReplayStore;
  settingsOpen: boolean;
  /** The level being played is not a manifest file (a shared link; the editor's draft): no progress is kept for it. */
  customLevel: { id: string; name: string } | null;
  /** Something to tell the player that is not a level issue (a shared link that could not be opened). */
  notice: string | null;
  /** Set once the game is up at `?edit`: what the level editor drives. */
  editorHost: EditorHost | null;
  /** The editor's mode, or null outside the editor. */
  editorMode: EditorMode | null;
};

/** Stable for the component's lifetime; each call acts on whatever runtime is live (nothing before boot). */
export type GameRuntimeControls = {
  loadLevel(levelId?: string, options?: LevelLoadOptions): void;
  /** Reload the current level from its spawn, fetching the file again (R, Reload). */
  restart(): void;
  /** Zero-based manifest index (1-9); out of range does nothing. */
  selectLevel(index: number): void;
  togglePause(): void;
  resume(): void;
  isPaused(): boolean;
  resetProgress(): void;
  setVolume(volume: number): void;
  /** Browsers start audio suspended until a user gesture: every keydown offers one. */
  resumeAudio(): void;
  /** The dialogue overlay timed out. */
  dismissDialogue(): void;
  /** The settings screen (controls, replays): pauses the game while it is open. */
  openSettings(): void;
  closeSettings(): void;
  /** The tab was hidden: pause a game that is playing. */
  pauseIfPlaying(): void;
  setBindings(bindings: Bindings): void;
  setGhostMode(mode: GhostMode): void;
  /** Check a pasted replay code by playing it, and keep it as the level's imported ghost when it finishes the level. */
  importReplay(text: string): Promise<ImportOutcome>;
  dismissNotice(): void;
};

/**
 * The game behind the React shell: the WASM module and `Game`, the renderer and its textures, the level loader, saved
 * progress, audio and the game loop, created once per mount and torn down on unmount. React state changes only on
 * the rare transitions listed in `GameRuntimeState`; the per-frame work is in `startGameLoop`.
 */
export const useGameRuntime = (options: GameRuntimeOptions): { state: GameRuntimeState; controls: GameRuntimeControls; actions: Actions } => {
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const [boot, setBoot] = useState<BootState>({ phase: 'loading' });
  const [audioStatus, setAudioStatus] = useState<AudioStatus>({ pending: true, failed: [] });
  const [phase, setPhase] = useState<SessionPhase>('playing');
  const [levels, setLevels] = useState<LevelManifestEntry[]>(DEFAULT_LEVELS);
  const [currentLevelId, setCurrentLevelId] = useState<string>(DEFAULT_LEVELS[0].id);
  const [metadata, setMetadata] = useState<LevelMetadata>({
    id: DEFAULT_LEVELS[0].id,
    name: DEFAULT_LEVELS[0].name ?? DEFAULT_LEVELS[0].id,
    description: '',
    author: '',
  });
  const [issues, setIssues] = useState<LevelIssueSummary | null>(null);
  const [finishedCount, setFinishedCount] = useState(0);
  const [volume, setVolumeState] = useState(INITIAL_VOLUME);
  const [completedRun, setCompletedRun] = useState<CompletedRun | null>(null);
  const [dialogue, setDialogue] = useState<ShownDialogue | null>(null);
  const [bindings, setBindingsState] = useState<Bindings>(() => loadBindings(browserStorage()));
  const [replays, setReplays] = useState<ReplayStore>(() => loadReplayStore(browserStorage()));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [customLevel, setCustomLevel] = useState<{ id: string; name: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editorHost, setEditorHost] = useState<EditorHost | null>(null);
  const [editorMode, setEditorMode] = useState<EditorMode | null>(options.editMode ? 'edit' : null);

  // One input layer for the page's life: the devices press its actions, the loop polls it.
  const actionsRef = useRef<Actions | null>(null);
  if (!actionsRef.current) actionsRef.current = new Actions();
  const actions = actionsRef.current;

  // What the controls and the game's callbacks read. The pause flag is never React state per frame: `phase` only
  // mirrors it for the overlays, on the rare transitions.
  const live = useRef({
    audio: null as AudioManager | null,
    game: null as Game | null,
    // Set last at boot: until then level switches do nothing.
    load: null as ((levelId?: string, options?: LevelLoadOptions) => Promise<boolean>) | null,
    pause: createPauseControl(),
    progress: emptyProgress(),
    levels: DEFAULT_LEVELS as LevelManifestEntry[],
    // The level being loaded or shown (moves as soon as a load starts) ...
    currentLevelId: DEFAULT_LEVELS[0].id,
    // ... and the one the simulation actually holds: a goal or checkpoint is credited to it even while another
    // level's fetch is still in flight.
    simLevelId: DEFAULT_LEVELS[0].id,
    volume: INITIAL_VOLUME,
    // The dialogue lines of the level the simulation holds.
    dialogueLines: [] as DialogueLine[],
    dialogueKey: 0,
    // What the input devices and the replay machinery read; the React states above only mirror them for the overlays.
    bindings: loadBindings(browserStorage()),
    replays: emptyReplayStore(),
    recorder: new ReplayRecorder(),
    // The finish time of the ghost racing the current run, if any.
    ghostTicks: null as number | null,
    settingsOpen: false,
    // The settings screen paused a game that was playing, so closing it resumes.
    settingsPaused: false,
    importReplay: null as ((text: string) => Promise<ImportOutcome>) | null,
    // Loads a level object instead of a manifest file (set at boot, with `load`).
    loadData: null as ((level: unknown, entry: LevelManifestEntry) => Promise<boolean>) | null,
    // The non-manifest level the simulation holds or is loading, if any.
    custom: null as CustomLevel | null,
    // `play` outside the editor; in it, `edit` (the simulation stands still) or `playtest`.
    mode: (options.editMode ? 'edit' : 'play') as 'play' | EditorMode,
    // The playtest reached a goal: the simulation waits for the editor.
    playtestDone: false,
    editorListener: null as EditorListener | null,
    loadCustom: null as ((custom: CustomLevel) => Promise<boolean>) | null,
    decorate: null as ((scene: Scene, frame: FrameState) => void) | null,
  });

  const controlsRef = useRef<GameRuntimeControls | null>(null);
  if (!controlsRef.current) {
    const l = live.current;
    const loadLevel = (levelId?: string, loadOptions?: LevelLoadOptions) => {
      const load = l.load;
      // Not under the settings screen: the load would resume the game behind it.
      if (!load || l.settingsOpen) return;
      setCustom(null);
      // A load that a newer one replaced leaves the pause alone: the newer one resumes when it lands.
      load(levelId, loadOptions).then((latest) => { if (latest) setPhase(l.pause.resume()); }, (error) => console.warn('Failed to reload level:', error));
    };
    const setCustom = (custom: CustomLevel | null) => {
      l.custom = custom;
      setCustomLevel(custom ? { id: custom.id, name: custom.name } : null);
    };
    // A level object, from its start (a custom level has no saved checkpoint): a shared link, the editor's draft.
    const loadCustom = (custom: CustomLevel): Promise<boolean> => {
      const loadData = l.loadData;
      if (!loadData) return Promise.resolve(false);
      setCustom(custom);
      return loadData(custom.level, { id: custom.id, file: custom.name, name: custom.name }).then((latest) => {
        if (latest) setPhase(l.pause.resume());
        return latest;
      });
    };
    l.loadCustom = loadCustom;
    const storage = browserStorage();
    controlsRef.current = {
      loadLevel,
      restart: () => {
        if (l.custom) void loadCustom(l.custom);
        else loadLevel(l.currentLevelId, { cacheBust: true, restart: true });
      },
      selectLevel: (index) => {
        if (index >= 0 && index < l.levels.length) loadLevel(l.levels[index].id);
      },
      togglePause: () => setPhase(l.pause.toggle()),
      resume: () => setPhase(l.pause.resume()),
      isPaused: () => l.pause.isPaused(),
      resetProgress: () => {
        clearProgress(browserStorage());
        clearReplayStore(browserStorage());
        l.replays = emptyReplayStore();
        setReplays(l.replays);
        l.progress = emptyProgress();
        setFinishedCount(0);
        loadLevel(l.levels[0]?.id, { restart: true });
      },
      setVolume: (value) => {
        l.volume = value;
        setVolumeState(value);
        l.audio?.setVolume(value);
      },
      resumeAudio: () => l.audio?.resumeContext(),
      dismissDialogue: () => setDialogue(null),
      openSettings: () => {
        if (l.settingsOpen) return;
        l.settingsOpen = true;
        l.settingsPaused = l.pause.phase() === 'playing';
        setPhase(l.pause.pause());
        setSettingsOpen(true);
      },
      closeSettings: () => {
        if (!l.settingsOpen) return;
        l.settingsOpen = false;
        setSettingsOpen(false);
        if (l.settingsPaused && l.pause.phase() === 'paused') setPhase(l.pause.resume());
        l.settingsPaused = false;
      },
      pauseIfPlaying: () => {
        // The editor's edit mode has nothing running to pause.
        if (l.mode !== 'edit') setPhase(l.pause.pause());
      },
      setBindings: (next) => {
        l.bindings = next;
        saveBindings(storage, next);
        setBindingsState(next);
      },
      setGhostMode: (mode) => {
        l.replays = withGhostMode(l.replays, mode);
        saveReplayStore(storage, l.replays);
        setReplays(l.replays);
      },
      importReplay: async (text) => {
        const run = l.importReplay;
        if (!run) return { ok: false, error: 'The game is still loading.' };
        const outcome = await run(text);
        if (outcome.ok) {
          l.replays = withImportedReplay(l.replays, outcome.code, outcome.replay, outcome.ticks);
          saveReplayStore(storage, l.replays);
          setReplays(l.replays);
        }
        return outcome;
      },
      dismissNotice: () => setNotice(null),
    };
  }

  useEffect(() => {
    const canvas = optionsRef.current.canvasRef.current;
    if (!canvas) return;
    const l = live.current;
    let stopLoop: (() => void) | null = null;
    let game: Game | null = null;
    let ghostRef: Ghost | null = null;
    let renderer: Renderer | null = null;
    // Set by cleanup. React StrictMode runs this effect twice in dev, and the first run's async init would
    // otherwise carry on as a second game + renderer on the same canvas (never resized, drawn over the live one).
    let disposed = false;
    const audio = new AudioManager();
    audio.setVolume(l.volume);
    l.audio = audio;
    l.bindings = loadBindings(browserStorage());
    l.replays = loadReplayStore(browserStorage());
    const keyboard = new KeyboardInput(actions, () => l.bindings.keyboard);
    const gamepad = new GamepadInput(actions, () => l.bindings.gamepad);
    // Pause and restart come from any device (keyboard, pad, touch) as actions. Escape closes the settings screen.
    const stopShellActions = actions.onShellAction((action) => {
      const c = controlsRef.current;
      if (!c) return;
      // In the editor, Esc and R are the editor's (back to editing, play again).
      if (l.mode !== 'play') {
        l.editorListener?.onShellAction(action);
        return;
      }
      if (l.settingsOpen) {
        if (action === 'pause') c.closeSettings();
        return;
      }
      if (action === 'pause') c.togglePause(); else c.restart();
    });
    // A hidden tab (another tab, a locked phone, a minimised app) pauses a game in progress, and a pad is let go of.
    const onVisibility = () => {
      if (!document.hidden) return;
      controlsRef.current?.pauseIfPlaying();
      gamepad.reset();
    };
    document.addEventListener('visibilitychange', onVisibility);

    // A share link pasted over the open game only changes the fragment, which reloads nothing: start over, as a fresh
    // visit to the link would (an editor draft is autosaved).
    let shareCodeShown = readShareCode(window.location.hash);
    const onHashChange = () => {
      const code = readShareCode(window.location.hash);
      if (code && code !== shareCodeShown) window.location.reload();
      shareCodeShown = code;
    };
    window.addEventListener('hashchange', onHashChange);

    // The observer only records the latest size; the game loop applies it right before drawing. Resizing a
    // canvas clears it, so doing that from the observer callback (after rAF) would present a blank frame.
    let pendingSize: CanvasSize | null = null;
    const stopObservingSize = observeCanvasSize(canvas, (size) => { pendingSize = size; });

    // `?e2e` only: the real-WASM test lane's seam (src/game/e2eHook.ts). Frozen until a test plays something.
    const e2e = e2eRequested(window.location.search) ? new E2eControl() : null;

    const run = async () => {
      // Sounds load beside everything else instead of ahead of it: a slow or missing one never delays the first
      // frame, and `loadSfxBank` never rejects. Names that failed are shown (and stay silent in play).
      void loadSfxTable(assetUrl('audio/sfx.json'), assetUrl('audio/'))
        .then(async ({ table, failed: dropped }) => {
          const { failed } = await audio.loadSfxBank(table.sounds);
          if (!disposed) setAudioStatus({ pending: false, failed: [...dropped, ...failed] });
        });

      const wasmModule = await loadWasmModule();
      if (disposed) return;
      const liveGame = new wasmModule.Game();
      game = liveGame;
      liveGame.setSoundCallback((soundName: string) => audio.playSfx(soundName));
      const storage = browserStorage();
      l.progress = loadProgress(storage);
      const remember = (progress: Progress) => {
        l.progress = progress;
        saveProgress(storage, progress);
      };
      // A second game for the ghost: raced from tick 0 of the same level, drawn pale beside the live dogs.
      const ghost = new Ghost(wasmModule);
      ghostRef = ghost;
      liveGame.setLevelCompleteCallback((results) => {
        e2e?.onComplete(results);
        const levelId = l.simLevelId;
        const run: MissionResult = { ...results };
        if (l.mode === 'playtest') {
          // The editor shows the result; the simulation waits where it finished.
          l.playtestDone = true;
          l.editorListener?.onPlaytestComplete(run);
          return;
        }
        if (l.custom) {
          // Not a manifest level: the results are shown, nothing is kept.
          l.recorder.clear();
          setCompletedRun({ run, best: run, previous: null, replay: null });
          setDialogue(null);
          setPhase(l.pause.complete());
          return;
        }
        const previous = l.progress.bests[levelId] ?? null;
        remember(withCompleted(l.progress, levelId, run));
        // The run's keys, up to and including this tick: kept as the level's best when it started at the spawn and is
        // faster than the stored one (the ghost of the next start), and offered as a code to copy either way.
        const replay = l.recorder.toReplay();
        l.recorder.clear();
        let completedReplay: CompletedReplay | null = null;
        if (replay) {
          const code = encodeReplay(replay);
          const offered = withBestReplay(l.replays, code, replay, run.ticks);
          if (offered.improved) {
            l.replays = offered.store;
            saveReplayStore(storage, l.replays);
            setReplays(l.replays);
          }
          completedReplay = { code, full: isFullRun(replay), newBest: offered.improved, ghostTicks: l.ghostTicks };
        }
        setCompletedRun({ run, best: l.progress.bests[levelId], previous, replay: completedReplay });
        setDialogue(null);
        setFinishedCount(completedCount(l.levels, l.progress));
        const route = resolveNextLevel(l.levels, levelId);
        if (route.kind === 'end' && route.reason === 'unknown-next') {
          console.warn(`[manifest] level "${levelId}" has next "${l.levels.find((level) => level.id === levelId)?.next}", which is not in the manifest: the route ends there.`);
        }
        setPhase(l.pause.complete());
      });
      liveGame.setCheckpointCallback((index) => {
        if (!l.custom) remember(withCheckpoint(l.progress, l.simLevelId, index));
      });
      // Fires once per box per load (the sim's rule); only this, never a frame, touches React state.
      liveGame.setDialogueCallback((index) => {
        const line = l.dialogueLines[index];
        if (line) setDialogue({ ...line, key: ++l.dialogueKey });
      });

      // Handles webglcontextlost/restored itself: the loop below pauses on loss and resumes once textures are back.
      const liveRenderer = new Renderer(
        canvas, vertexShaderSource, fragmentShaderSource, backgroundVertexSource, backgroundFragmentSource,
        powerPreferenceFor(window.location.search),
      );
      renderer = liveRenderer;
      const applyPendingSize = () => {
        if (!pendingSize) return;
        liveRenderer.resize(pendingSize);
        pendingSize = null;
      };
      applyPendingSize();
      const [playerTexture, platformTexture] = await Promise.all([
        liveRenderer.loadTexture(WAZZY_SPRITESHEET_URL),
        // Tiled along each platform (REPEAT), see platformTiles in gl/sprites.ts.
        liveRenderer.loadTexture(PLATFORM_TEXTURE_URL, { repeat: true }),
        liveRenderer.loadEntityAtlas(),
      ]);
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
      const { loadBackgroundLayers, loadDecorLayers } = createLevelAssetLoader(liveRenderer, () => `[level ${l.currentLevelId}]`);
      const { load, loadData } = createLevelLoader({
        fetch: (url) => fetch(url),
        loadLevel: (level) => loadSimLevel(wasmModule, liveGame, level),
        game: liveGame,
        levels: () => l.levels,
        assets,
        loadBackgroundLayers,
        loadDecorLayers,
        progress: () => l.progress,
        saveProgress: remember,
        playMusic: (url) => void audio.playMusic(url),
        disposed: () => disposed,
        onTarget: (levelId) => {
          l.currentLevelId = levelId;
          setCurrentLevelId(levelId);
        },
        onSimLevel: (levelId) => {
          l.simLevelId = levelId;
          setCompletedRun(null);
        },
        onSimLoaded: ({ levelId, level, checkpoint }) => {
          // A press made before the load is not played into the new level (a key held through it stays held).
          actions.discard();
          l.playtestDone = false;
          if (l.custom?.id === levelId) {
            // Custom levels are neither recorded nor raced.
            l.recorder.clear();
            ghost.stop();
            l.ghostTicks = null;
            return;
          }
          const hash = isReplayable(level) ? levelHash(level) : null;
          if (hash) l.recorder.begin({ levelId, levelHash: hash, checkpoint }); else l.recorder.clear();
          // Race the stored replay the player chose, when it is of this very level and this version, and the run
          // starts at the spawn (a ghost shares the live run's clock).
          ghost.stop();
          l.ghostTicks = null;
          if (!hash) return;
          const migrated = migrateStoredReplays(l.replays, levelId, level);
          if (migrated !== l.replays) {
            l.replays = migrated;
            saveReplayStore(storage, l.replays);
            setReplays(l.replays);
          }
          const source = checkpoint === null ? ghostSource(l.replays, levelId) : null;
          const decoded = source ? decodeReplay(source.code) : null;
          const resolved = decoded?.ok ? resolveReplay(decoded.replay, { levelId, level }) : null;
          if (source && resolved?.ok && ghost.start(level, resolved.replay)) l.ghostTicks = source.ticks;
        },
        onDialogue: (lines) => {
          l.dialogueLines = lines;
          setDialogue(null);
        },
        onIssues: setIssues,
        onMetadata: setMetadata,
      });

      const manifest = await loadManifest();
      l.levels = manifest;
      setLevels(manifest);
      setFinishedCount(completedCount(l.levels, l.progress));
      l.loadData = loadData;
      // A shared level link (`#level=...`) plays that level; the editor (`?edit`) opens it itself.
      const shareCode = optionsRef.current.editMode ? null : readShareCode(window.location.hash);
      let sharedLoaded = false;
      if (shareCode) {
        const { decodeLevelShare } = await import('../lib/levelShare');
        const shared = await decodeLevelShare(shareCode);
        if (disposed) return;
        if (shared.ok) {
          const name = shared.level.name?.trim() || 'Shared level';
          const custom: CustomLevel = { id: SHARED_LEVEL_ID, name, level: shared.level };
          l.custom = custom;
          setCustomLevel({ id: custom.id, name });
          sharedLoaded = await loadData(shared.level, { id: custom.id, file: 'shared link', name });
          if (shared.warnings.length > 0) setNotice(shared.warnings.join(' '));
        } else {
          setNotice(`Could not open the shared level: ${shared.error}`);
        }
      }
      // Boot where the player left off: the first level not yet finished (the first entry when all are).
      if (!sharedLoaded) {
        l.custom = null;
        setCustomLevel(null);
        await load(startingLevel(l.levels, l.progress)?.id);
      }
      if (disposed) return;
      // Import a pasted replay code: played in a scratch game, kept only if it finishes the level.
      const loadCoreLevel = async (entry: LevelManifestEntry): Promise<CoreLevel | null> => {
        try {
          const response = await fetch(assetUrl(`levels/${entry.file}`));
          return response.ok ? normalizeLevelData(await response.json()).coreLevel : null;
        } catch {
          return null;
        }
      };
      l.importReplay = (text) => importReplayCode(text, {
        levels: l.levels,
        loadLevel: loadCoreLevel,
        module: wasmModule,
        createGame: () => new wasmModule.Game(),
        release: (scratch) => (scratch as Game).delete(),
      });
      l.load = load;
      l.game = liveGame;

      // Ability overlay: markup is rendered once, the loop fills it in (no React state per frame).
      const abilityHud = optionsRef.current.abilityHudRef.current;
      const writeAbilityHud = abilityHud ? createAbilityHudWriter(abilityHud) : null;
      stopLoop = startGameLoop({
        module: wasmModule,
        game: liveGame,
        renderer: liveRenderer,
        input: e2e ? e2e.wrap(actions) : actions,
        assets,
        paused: () => l.pause.isPaused() || l.mode === 'edit' || l.playtestDone || (e2e?.frozen ?? false),
        beforeFrame: applyPendingSize,
        pollInputs: () => gamepad.poll(),
        beforeTick: (bits) => l.recorder.push(bits),
        ghost,
        motion: () => l.bindings.motion,
        overlay: (frame) => optionsRef.current.authoringOverlay(frame, canvas, liveRenderer.getGpuInfo()),
        cullDebug: () => optionsRef.current.cullDebug(),
        decorate: (scene, frame) => l.decorate?.(scene, frame),
        afterDraw: (frame) => {
          e2e?.onDraw(frame);
          writeAbilityHud?.(frame);
          const cullReadout = optionsRef.current.cullReadoutRef.current;
          if (optionsRef.current.cullDebug() && cullReadout) {
            const text = formatCullStats(liveRenderer.getCullStats());
            if (cullReadout.textContent !== text) cullReadout.textContent = text;
          }
        },
      });
      if (optionsRef.current.editMode) {
        setEditorHost({
          module: wasmModule,
          canvas,
          levels: () => l.levels,
          fetchLevel: async (levelId) => {
            const entry = resolveLevelEntry(l.levels, levelId);
            if (entry.id !== levelId) throw new Error(`No level "${levelId}" in the manifest.`);
            const response = await fetch(`${assetUrl(`levels/${entry.file}`)}?ts=${Date.now()}`);
            if (!response.ok) throw new Error(`Failed to fetch ${entry.file}: HTTP ${response.status}`);
            return response.json();
          },
          loadBackgroundLayers,
          loadDecorLayers,
          setDecorator: (decorate) => { l.decorate = decorate; },
          setListener: (listener) => { l.editorListener = listener; },
          setMode: (mode) => {
            l.mode = mode;
            l.playtestDone = false;
            setEditorMode(mode);
            if (mode === 'edit') {
              setDialogue(null);
              setPhase(l.pause.resume());
            }
          },
          playtest: (level, name) => {
            l.mode = 'playtest';
            setEditorMode('playtest');
            return l.loadCustom?.({ id: EDITOR_LEVEL_ID, name, level }) ?? Promise.resolve(false);
          },
        });
      }
      if (e2e) {
        window.__bv = {
          ready: true,
          levels: () => l.levels.map((level) => level.id),
          ticks: () => e2e.tickCount,
          gpu: () => liveRenderer.getGpuInfo(),
          drawn: () => e2e.drawn,
          load: async (levelId) => {
            e2e.frozen = true;
            const loaded = await load(levelId, { restart: true });
            setPhase(l.pause.resume());
            return loaded;
          },
          freeze: (on) => { e2e.frozen = on; },
          play: async (levelId, code) => {
            e2e.frozen = true;
            if (!(await load(levelId, { restart: true }))) return { completed: false, ticks: 0, reason: `Level ${levelId} did not load.` };
            setPhase(l.pause.resume());
            return e2e.start(code);
          },
        };
      }
      setBoot({ phase: 'ready' });
    };

    run().catch((error: unknown) => {
      console.error('Failed to initialize game:', error);
      if (!disposed) setBoot({ phase: 'error', message: error instanceof Error ? error.message : String(error) });
    });

    return () => {
      disposed = true;
      stopObservingSize();
      if (e2e) delete window.__bv;
      stopLoop?.();
      renderer?.dispose();
      stopShellActions();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('hashchange', onHashChange);
      keyboard.dispose();
      gamepad.reset();
      ghostRef?.dispose();
      audio.dispose();
      if (l.audio === audio) l.audio = null;
      l.load = null;
      l.loadData = null;
      l.game = null;
      l.importReplay = null;
      l.decorate = null;
      l.editorListener = null;
      game?.delete();
    };
    // `actions` is created once for the component's life (a ref), so the effect still runs once per mount.
  }, [actions]);

  return {
    state: {
      boot, audioStatus, phase, levels, currentLevelId, metadata, issues, finishedCount, volume, completedRun, dialogue, bindings, replays, settingsOpen,
      customLevel, notice, editorHost, editorMode,
    },
    controls: controlsRef.current,
    actions,
  };
};

/** The level manifest, or the built-in list when it is missing or unreadable. */
const loadManifest = async (): Promise<LevelManifestEntry[]> => {
  try {
    const response = await fetch(assetUrl('levels/manifest.json'));
    if (!response.ok) return DEFAULT_LEVELS;
    return normalizeLevelManifest(await response.json());
  } catch (error) {
    console.warn('Error loading level manifest, using default:', error);
    return DEFAULT_LEVELS;
  }
};
