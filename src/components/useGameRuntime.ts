import { useEffect, useRef, useState, type RefObject } from 'react';
import { AudioManager } from '../audio/AudioManager';
import { createAbilityHudWriter } from '../game/abilityHud';
import { createLevelAssetLoader } from '../game/levelAssets';
import { createLevelLoader, type LevelLoadOptions, type LevelMetadata } from '../game/levelLoader';
import { KeyboardInput } from '../game/input';
import { startGameLoop, type SceneAssets } from '../game/loop';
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
import type { FrameState } from '../game/snapshot';
import { Renderer } from '../gl/renderer';
import { emptyDecorLayers } from '../gl/scene';
import { assetUrl } from '../lib/assetUrl';
import type { AuthoringOverlay } from '../lib/authoring';
import { observeCanvasSize, type CanvasSize } from '../lib/canvasSize';
import { formatCullStats } from '../lib/culling';
import { DEFAULT_PLATFORMS, type DialogueLine } from '../lib/levelData';
import { DEFAULT_LEVELS, normalizeLevelManifest, type LevelManifestEntry } from '../lib/levelManifest';
import type { LevelIssueSummary } from '../lib/levelValidator';
import { loadWasmModule, type Game } from '../wasm/loader';

import vertexShaderSource from '../gl/shaders/tex.vert.glsl?raw';
import fragmentShaderSource from '../gl/shaders/tex.frag.glsl?raw';
import backgroundFragmentSource from '../gl/shaders/background.frag.glsl?raw';
import backgroundVertexSource from '../gl/shaders/background.vert.glsl?raw';

const WAZZY_SPRITESHEET_URL = './wazzy_spritesheet.png';
const PLATFORM_TEXTURE_URL = './platform.png';
// Keys are the sound names the simulation emits (`Game::dispatchEvents` in cpp/src/Game.cpp); `playSfx` ignores unknown names.
const SFX_URLS: Record<string, string> = {
  jump: './jump.mp3',
  land: './land.mp3',
  ground_pound: './ground_pound.mp3',
  hover: './hover.mp3',
  switch: './switch.mp3',
};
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
  authoringOverlay: (frame: FrameState, canvas: HTMLCanvasElement) => AuthoringOverlay | null;
  cullDebug: () => boolean;
};

/** The finished run the complete screen shows, with the level's best after it was merged in. */
export type CompletedRun = { run: MissionResult; best: LevelBest; previous: LevelBest | null };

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
};

/** Stable for the component's lifetime; each call acts on whatever runtime is live (nothing before boot). */
export type GameRuntimeControls = {
  loadLevel(levelId?: string, options?: LevelLoadOptions): void;
  /** Reload the current level from its spawn, fetching the file again (R, Reload). */
  restart(): void;
  /** Zero-based manifest index (1-9); out of range does nothing. */
  selectLevel(index: number): void;
  switchCharacter(): void;
  togglePause(): void;
  resume(): void;
  isPaused(): boolean;
  resetProgress(): void;
  setVolume(volume: number): void;
  /** Browsers start audio suspended until a user gesture: every keydown offers one. */
  resumeAudio(): void;
  /** The dialogue overlay timed out. */
  dismissDialogue(): void;
};

/**
 * The game behind the React shell: the WASM module and `Game`, the renderer and its textures, the level loader, saved
 * progress, audio and the game loop, created once per mount and torn down on unmount. React state changes only on
 * the rare transitions listed in `GameRuntimeState`; the per-frame work is in `startGameLoop`.
 */
export const useGameRuntime = (options: GameRuntimeOptions): { state: GameRuntimeState; controls: GameRuntimeControls } => {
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
  });

  const controlsRef = useRef<GameRuntimeControls | null>(null);
  if (!controlsRef.current) {
    const l = live.current;
    const loadLevel = (levelId?: string, loadOptions?: LevelLoadOptions) => {
      const load = l.load;
      if (!load) return;
      // A load that a newer one replaced leaves the pause alone: the newer one resumes when it lands.
      load(levelId, loadOptions).then((latest) => { if (latest) setPhase(l.pause.resume()); }, (error) => console.warn('Failed to reload level:', error));
    };
    controlsRef.current = {
      loadLevel,
      restart: () => loadLevel(l.currentLevelId, { cacheBust: true, restart: true }),
      selectLevel: (index) => {
        if (index >= 0 && index < l.levels.length) loadLevel(l.levels[index].id);
      },
      switchCharacter: () => l.game?.switchCharacter(),
      togglePause: () => setPhase(l.pause.toggle()),
      resume: () => setPhase(l.pause.resume()),
      isPaused: () => l.pause.isPaused(),
      resetProgress: () => {
        clearProgress(browserStorage());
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
    };
  }

  useEffect(() => {
    const canvas = optionsRef.current.canvasRef.current;
    if (!canvas) return;
    const l = live.current;
    let stopLoop: (() => void) | null = null;
    let game: Game | null = null;
    let renderer: Renderer | null = null;
    // Set by cleanup. React StrictMode runs this effect twice in dev, and the first run's async init would
    // otherwise carry on as a second game + renderer on the same canvas (never resized, drawn over the live one).
    let disposed = false;
    const audio = new AudioManager();
    audio.setVolume(l.volume);
    l.audio = audio;
    const input = new KeyboardInput();

    // The observer only records the latest size; the game loop applies it right before drawing. Resizing a
    // canvas clears it, so doing that from the observer callback (after rAF) would present a blank frame.
    let pendingSize: CanvasSize | null = null;
    const stopObservingSize = observeCanvasSize(canvas, (size) => { pendingSize = size; });

    const run = async () => {
      // Sounds load beside everything else instead of ahead of it: a slow or missing one never delays the first
      // frame, and `loadSfxBank` never rejects. Names that failed are shown (and stay silent in play).
      void audio.loadSfxBank(SFX_URLS).then(({ failed }) => {
        if (!disposed) setAudioStatus({ pending: false, failed });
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
      liveGame.setLevelCompleteCallback((results) => {
        const levelId = l.simLevelId;
        const run: MissionResult = { ...results };
        const previous = l.progress.bests[levelId] ?? null;
        remember(withCompleted(l.progress, levelId, run));
        setCompletedRun({ run, best: l.progress.bests[levelId], previous });
        setDialogue(null);
        setFinishedCount(completedCount(l.levels, l.progress));
        const route = resolveNextLevel(l.levels, levelId);
        if (route.kind === 'end' && route.reason === 'unknown-next') {
          console.warn(`[manifest] level "${levelId}" has next "${l.levels.find((level) => level.id === levelId)?.next}", which is not in the manifest: the route ends there.`);
        }
        setPhase(l.pause.complete());
      });
      liveGame.setCheckpointCallback((index) => remember(withCheckpoint(l.progress, l.simLevelId, index)));
      // Fires once per box per load (the sim's rule); only this, never a frame, touches React state.
      liveGame.setDialogueCallback((index) => {
        const line = l.dialogueLines[index];
        if (line) setDialogue({ ...line, key: ++l.dialogueKey });
      });

      // Handles webglcontextlost/restored itself: the loop below pauses on loss and resumes once textures are back.
      const liveRenderer = new Renderer(canvas, vertexShaderSource, fragmentShaderSource, backgroundVertexSource, backgroundFragmentSource);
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
      const { load } = createLevelLoader({
        fetch: (url) => fetch(url),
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
      // Boot where the player left off: the first level not yet finished (the first entry when all are).
      await load(startingLevel(l.levels, l.progress)?.id);
      if (disposed) return;
      l.load = load;
      l.game = liveGame;

      // Ability overlay: markup is rendered once, the loop fills it in (no React state per frame).
      const abilityHud = optionsRef.current.abilityHudRef.current;
      const writeAbilityHud = abilityHud ? createAbilityHudWriter(abilityHud) : null;
      stopLoop = startGameLoop({
        module: wasmModule,
        game: liveGame,
        renderer: liveRenderer,
        input,
        assets,
        paused: () => l.pause.isPaused(),
        beforeFrame: applyPendingSize,
        overlay: (frame) => optionsRef.current.authoringOverlay(frame, canvas),
        cullDebug: () => optionsRef.current.cullDebug(),
        afterDraw: (frame) => {
          writeAbilityHud?.(frame);
          const cullReadout = optionsRef.current.cullReadoutRef.current;
          if (optionsRef.current.cullDebug() && cullReadout) {
            const text = formatCullStats(liveRenderer.getCullStats());
            if (cullReadout.textContent !== text) cullReadout.textContent = text;
          }
        },
      });
      setBoot({ phase: 'ready' });
    };

    run().catch((error: unknown) => {
      console.error('Failed to initialize game:', error);
      if (!disposed) setBoot({ phase: 'error', message: error instanceof Error ? error.message : String(error) });
    });

    return () => {
      disposed = true;
      stopObservingSize();
      stopLoop?.();
      renderer?.dispose();
      input.dispose();
      audio.dispose();
      if (l.audio === audio) l.audio = null;
      l.load = null;
      l.game = null;
      game?.delete();
    };
  }, []);

  return {
    state: { boot, audioStatus, phase, levels, currentLevelId, metadata, issues, finishedCount, volume, completedRun, dialogue },
    controls: controlsRef.current,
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
