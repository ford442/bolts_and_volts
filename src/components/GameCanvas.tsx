import React, { useRef, useEffect, useState } from 'react';
import { Renderer } from '../gl/renderer';
import type { BackgroundLayer, DecorLayers } from '../gl/scene';
import { loadWasmModule, type Game } from '../wasm/loader';
import { AudioManager } from '../audio/AudioManager';
import { DEFAULT_LEVELS, normalizeLevelManifest, resolveLevelEntry, resolveMusicUrl, type LevelManifestEntry } from '../lib/levelManifest';
import {
  GRID_STEPS,
  INITIAL_AUTHORING_STATE,
  cycleGridStep,
  platformSnippet,
  screenToWorld,
  snapToGrid,
  viewSize,
  type AuthoringOverlay,
  type AuthoringState,
} from '../lib/authoring';
import { formatCullStats } from '../lib/culling';
import { observeCanvasSize, type CanvasSize } from '../lib/canvasSize';
import { reportLevelIssues, summarizeLevelIssues, validateLevel, type LevelIssueSummary } from '../lib/levelValidator';
import { DEFAULT_BACKGROUND_LAYER, DEFAULT_PLATFORMS, isRecord, normalizeLevelData } from '../lib/levelData';
import { EMPTY_DECOR_LAYERS, createLevelAssetLoader } from '../game/levelAssets';
import { KeyboardInput, isPlainPress } from '../game/input';
import { assetUrl } from '../lib/assetUrl';
import { startGameLoop, type SceneAssets } from '../game/loop';
import {
  browserStorage,
  clearProgress,
  completedCount,
  createLoadSequence,
  createPauseControl,
  emptyProgress,
  loadProgress,
  resolveNextLevel,
  saveProgress,
  startingLevel,
  withCheckpoint,
  withCompleted,
  type Progress,
  type SessionPhase,
} from '../game/session';
import type { FrameState } from '../game/snapshot';
import { createAbilityHudWriter } from '../game/abilityHud';
import AbilityHud from './AbilityHud';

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
const INITIAL_VOLUME = 0.5;

/** What the page is waiting on before the first frame: the WASM module, the textures and the first level. */
type BootState = { phase: 'loading' } | { phase: 'ready' } | { phase: 'error'; message: string };
/** Sounds load beside the game, not before it: `failed` names those that never arrived (they stay silent). */
type AudioStatus = { pending: boolean; failed: string[] };

type LevelMetadata = {
  id: string;
  name: string;
  description: string;
  author: string;
};

/** Write `text` into `el` only when it changed: the game loop calls this every frame. */
const setText = (el: HTMLElement | null, text: string) => {
  if (el && el.textContent !== text) el.textContent = text;
};

/**
 * React shell around the game: mounts the canvas, level select, volume, overlays. Per-frame work lives in
 * `startGameLoop` (src/game/loop.ts); per-frame HUD text is written straight to DOM refs, so this component
 * only re-renders on level change, volume, hotkey toggles and level complete.
 */
const GameCanvas = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const abilityHudRef = useRef<HTMLDivElement>(null);
  const authoringInfoRef = useRef<HTMLDivElement>(null);
  const cullInfoRef = useRef<HTMLDivElement>(null);
  const audioManagerRef = useRef<AudioManager | null>(null);
  const gameInstanceRef = useRef<Game | null>(null);
  // `restart`: begin the level from its spawn, forgetting any saved checkpoint (R, Reload, Reset progress).
  const reloadLevelRef = useRef<((targetLevelId?: string, cacheBust?: boolean, restart?: boolean) => Promise<void>) | null>(null);
  const levelsRef = useRef<LevelManifestEntry[]>(DEFAULT_LEVELS);
  const currentLevelIdRef = useRef<string>(DEFAULT_LEVELS[0].id);
  // The level the simulation actually holds: set right after `game.loadLevel`, so a goal or checkpoint is credited to it
  // even while another level's fetch is still in flight (currentLevelIdRef moves as soon as a load starts).
  const simLevelIdRef = useRef<string>(DEFAULT_LEVELS[0].id);
  // Campaign rules live in src/game/session.ts; these refs are what the loop and handlers read. The pause flag is never
  // React state per frame: `phase` below only mirrors it for the overlays, on the rare transitions.
  const pauseRef = useRef(createPauseControl());
  const progressRef = useRef<Progress>(emptyProgress());
  // Level-authoring aids (G grid, Shift+G grid step, H authoring mode, P copy platform JSON).
  // The ref is what the key handler and game loop read; the state mirrors it for the React HUD.
  const authoringRef = useRef<AuthoringState>(INITIAL_AUTHORING_STATE);
  const mouseRef = useRef<{ u: number; v: number } | null>(null);
  const snappedCursorRef = useRef<{ x: number; y: number } | null>(null);
  const copyNoteTimerRef = useRef<number | undefined>(undefined);
  const [authoring, setAuthoring] = useState<AuthoringState>(INITIAL_AUTHORING_STATE);
  // K: cull debug (outlines the shrunken visible rect and shows drawn/total counters). Render-only.
  const cullDebugRef = useRef(false);
  const [cullDebug, setCullDebug] = useState(false);
  const [copyNote, setCopyNote] = useState('');
  const [volume, setVolume] = useState(INITIAL_VOLUME);
  const [phase, setPhase] = useState<SessionPhase>('playing');
  const [boot, setBoot] = useState<BootState>({ phase: 'loading' });
  const [audioStatus, setAudioStatus] = useState<AudioStatus>({ pending: true, failed: [] });
  const [finishedCount, setFinishedCount] = useState(0);
  const [availableLevels, setAvailableLevels] = useState<LevelManifestEntry[]>(DEFAULT_LEVELS);
  const [currentLevelId, setCurrentLevelId] = useState<string>(DEFAULT_LEVELS[0].id);
  const [levelIssues, setLevelIssues] = useState<LevelIssueSummary | null>(null);
  const [currentLevelMetadata, setCurrentLevelMetadata] = useState<LevelMetadata>({
    id: DEFAULT_LEVELS[0].id,
    name: DEFAULT_LEVELS[0].name ?? DEFAULT_LEVELS[0].id,
    description: '',
    author: '',
  });

  // Audio + one-shot hotkeys. Held movement keys are read by KeyboardInput in the game loop.
  useEffect(() => {
    audioManagerRef.current = new AudioManager();
    const audioManager = audioManagerRef.current;
    audioManager.setVolume(INITIAL_VOLUME);

    const handleKeyDown = (e: KeyboardEvent) => {
      audioManager.resumeContext();

      // One-shot hotkeys take plain presses only: Ctrl+R is the browser's reload (not "restart and forget the
      // checkpoint"), and a held R or C must not repeat.
      const plain = isPlainPress(e);

      // R key: reload current level JSON (great for iterating on map design)
      if (e.code === 'KeyR' && plain) {
        void reloadLevelRef.current?.(currentLevelIdRef.current, true, true);
      }

      // C key: switch between Bolts and Volts (the HUD picks the new character up from the next snapshot). Not while
      // paused: it acts on the simulation directly rather than through the (stopped) input step.
      if (e.code === 'KeyC' && plain && !pauseRef.current.isPaused()) {
        gameInstanceRef.current?.switchCharacter();
      }

      // Authoring hotkeys: only plain presses and never while a form control has focus, so they can't fight the
      // level dropdown, browser shortcuts or existing keys.
      const target = e.target as HTMLElement | null;
      const inFormControl = target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement;
      // Escape: pause / resume (on the complete screen only a level load ends the pause). Leaves a focused select alone,
      // where Escape closes its list.
      if (e.code === 'Escape' && !e.repeat && !inFormControl) {
        setPhase(pauseRef.current.toggle());
      }
      if (!inFormControl && plain) {
        const current = authoringRef.current;
        let next: AuthoringState | null = null;
        if (e.code === 'KeyG') {
          // G toggles the grid; Shift+G cycles its spacing (and turns it on so the change is visible).
          next = e.shiftKey
            ? { ...current, grid: true, gridStepIndex: cycleGridStep(current.gridStepIndex) }
            : { ...current, grid: !current.grid };
        } else if (e.code === 'KeyH') {
          next = { ...current, hud: !current.hud };
        } else if (e.code === 'KeyP' && current.hud) {
          const cursor = snappedCursorRef.current;
          if (cursor) {
            const snippet = platformSnippet(cursor);
            const note = (text: string) => {
              setCopyNote(text);
              window.clearTimeout(copyNoteTimerRef.current);
              copyNoteTimerRef.current = window.setTimeout(() => setCopyNote(''), 2000);
            };
            if (navigator.clipboard?.writeText) {
              navigator.clipboard.writeText(snippet).then(() => note('Copied platform JSON'), () => note('Clipboard blocked — see console'));
            } else {
              note('Clipboard unavailable — see console');
            }
            console.info('[authoring] platform snippet:', snippet);
          }
        }
        if (e.code === 'KeyK') {
          cullDebugRef.current = !cullDebugRef.current;
          setCullDebug(cullDebugRef.current);
        }
        if (next) {
          authoringRef.current = next;
          setAuthoring(next);
        }
      }

      if (plain && e.code.startsWith('Digit')) {
        const index = Number.parseInt(e.code.replace('Digit', ''), 10) - 1;
        if (index >= 0 && index < levelsRef.current.length) {
          const target = levelsRef.current[index];
          void reloadLevelRef.current?.(target.id, false);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      audioManager.dispose();
      window.clearTimeout(copyNoteTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let stopLoop: (() => void) | null = null;
    let gameInstance: Game | null = null;
    let rendererInstance: Renderer | null = null;
    // Set by cleanup. React StrictMode runs this effect twice in dev, and the first run's async init would
    // otherwise carry on as a second game + renderer on the same canvas (never resized, drawn over the live one).
    let disposed = false;
    const audioManager = audioManagerRef.current!;
    const input = new KeyboardInput();

    // The observer only records the latest size; the game loop applies it right before drawing. Resizing a
    // canvas clears it, so doing that from the observer callback (after rAF) would present a blank frame.
    let pendingSize: CanvasSize | null = null;
    const stopObservingSize = observeCanvasSize(canvas, (size) => { pendingSize = size; });

    const initializeAndRun = async () => {
      try {
        // Sounds load beside everything else instead of ahead of it: a slow or missing one never delays the first
        // frame, and `loadSfxBank` never rejects. Names that failed are shown (and stay silent in play).
        void audioManager.loadSfxBank(SFX_URLS).then(({ failed }) => {
          if (!disposed) setAudioStatus({ pending: false, failed });
        });

        const wasmModule = await loadWasmModule();
        if (disposed) return;
        const game = new wasmModule.Game();
        gameInstance = game;
        game.setSoundCallback((soundName: string) => audioManager.playSfx(soundName));
        const storage = browserStorage();
        progressRef.current = loadProgress(storage);
        const remember = (progress: Progress) => {
          progressRef.current = progress;
          saveProgress(storage, progress);
        };
        game.setLevelCompleteCallback(() => {
          const levelId = simLevelIdRef.current;
          remember(withCompleted(progressRef.current, levelId));
          setFinishedCount(completedCount(levelsRef.current, progressRef.current));
          const route = resolveNextLevel(levelsRef.current, levelId);
          if (route.kind === 'end' && route.reason === 'unknown-next') {
            console.warn(`[manifest] level "${levelId}" has next "${levelsRef.current.find((l) => l.id === levelId)?.next}", which is not in the manifest: the route ends there.`);
          }
          setPhase(pauseRef.current.complete());
        });
        game.setCheckpointCallback((index) => remember(withCheckpoint(progressRef.current, simLevelIdRef.current, index)));

        // Handles webglcontextlost/restored itself: the loop below pauses on loss and resumes once textures are back.
        const renderer = new Renderer(canvas, vertexShaderSource, fragmentShaderSource, backgroundVertexSource, backgroundFragmentSource);
        rendererInstance = renderer;
        const applyPendingSize = () => {
          if (!pendingSize) return;
          renderer.resize(pendingSize);
          pendingSize = null;
        };
        applyPendingSize();
        const [playerTexture, platformTexture] = await Promise.all([
          renderer.loadTexture(WAZZY_SPRITESHEET_URL),
          // Tiled along each platform (REPEAT), see platformTiles in gl/sprites.ts.
          renderer.loadTexture(PLATFORM_TEXTURE_URL, { repeat: true }),
          renderer.loadEntityAtlas(),
        ]);
        // Geometry starts as the level a new Game holds (Game.cpp defaultLevel) and changes only with loadLevel.
        const assets: SceneAssets = {
          playerTexture,
          platformTexture,
          backgroundLayers: [],
          decorLayers: EMPTY_DECOR_LAYERS,
          // Own copies: the loop writes mover positions into these objects (the default level has none, but still).
          platforms: DEFAULT_PLATFORMS.map((p) => ({ position: { ...p.position }, size: { ...p.size } })),
          platformVisualFlags: [],
          goals: [],
          launchers: [],
        };
        const { loadBackgroundLayers, loadDecorLayers } = createLevelAssetLoader(renderer, () => `[level ${currentLevelIdRef.current}]`);
        const setLevelAssets = (backgroundLayers: BackgroundLayer[], decorLayers: DecorLayers) => {
          assets.backgroundLayers = backgroundLayers;
          assets.decorLayers = decorLayers;
        };

        const loadManifest = async (): Promise<void> => {
          try {
            const response = await fetch(assetUrl('levels/manifest.json'));
            if (!response.ok) {
              levelsRef.current = DEFAULT_LEVELS;
              setAvailableLevels(DEFAULT_LEVELS);
              return;
            }
            const manifestObj: unknown = await response.json();
            const normalized = normalizeLevelManifest(manifestObj);
            levelsRef.current = normalized;
            setAvailableLevels(normalized);
          } catch (error) {
            console.warn('Error loading level manifest, using default:', error);
            levelsRef.current = DEFAULT_LEVELS;
            setAvailableLevels(DEFAULT_LEVELS);
          }
        };
        // Loads can overlap (a level picked while an earlier one is still being fetched). Each one checks `isCurrent`
        // after every await and quits when a later load has started, so the slow one cannot overwrite the newer
        // level's backgrounds and metadata. Resolves true when this load was still the latest at the end.
        const loads = createLoadSequence();
        const loadLevelData = async (targetLevelId?: string, cacheBust: boolean = false, restart: boolean = false): Promise<boolean> => {
          const isCurrent = loads.begin();
          const targetLevel = resolveLevelEntry(levelsRef.current, targetLevelId);
          currentLevelIdRef.current = targetLevel.id;
          setCurrentLevelId(targetLevel.id);
          const levelUrl = cacheBust
            ? `${assetUrl(`levels/${targetLevel.file}`)}?ts=${Date.now()}`
            : assetUrl(`levels/${targetLevel.file}`);
          const levelLabel = `${targetLevel.id} (${targetLevel.file})`;
          const manifestMetadata: LevelMetadata = {
            id: targetLevel.id,
            name: targetLevel.name ?? targetLevel.id,
            description: targetLevel.description ?? '',
            author: targetLevel.author ?? '',
          };
          const reportLoadFailure = (message: string, detail?: unknown): void => {
            if (!isCurrent()) return;
            const full = `[level ${levelLabel}] ${message}`;
            if (detail === undefined) console.error(full); else console.error(full, detail);
            setLevelIssues({ errors: 1, warnings: 0, first: full });
          };
          try {
            const levelResp = await fetch(levelUrl);
            if (!isCurrent() || disposed) return false;
            if (levelResp.ok) {
              const levelObj: unknown = await levelResp.json();
              if (!isCurrent() || disposed) return false;
              // Validation only reports; the lenient normalizer still decides what loads.
              const issues = validateLevel(levelObj);
              reportLevelIssues(levelLabel, issues);
              setLevelIssues(issues.length > 0 ? summarizeLevelIssues(levelLabel, issues) : null);
              const normalized = normalizeLevelData(levelObj);
              const { coreLevel } = normalized;
              game.loadLevel(coreLevel);
              simLevelIdRef.current = targetLevel.id;
              void audioManager.playMusic(resolveMusicUrl(targetLevel));
              // loadLevel is a pure reset (spawn, nothing reached). Resume a saved checkpoint on top of it, unless this
              // is a restart, or the level no longer has that checkpoint (edited): then forget it.
              const savedCheckpoint = progressRef.current.checkpoints[targetLevel.id];
              if (restart) {
                if (savedCheckpoint !== undefined) remember(withCheckpoint(progressRef.current, targetLevel.id, undefined));
              } else if (savedCheckpoint !== undefined && !game.restoreCheckpoint(savedCheckpoint)) {
                remember(withCheckpoint(progressRef.current, targetLevel.id, undefined));
              }
              // Same tick as loadLevel: the snapshot no longer carries geometry, so these are what gets drawn.
              assets.platforms = coreLevel.platforms;
              assets.platformVisualFlags = normalized.platformVisualFlags;
              assets.goals = coreLevel.goals ?? [];
              assets.launchers = coreLevel.launchers ?? [];
              const backgroundLayers = await loadBackgroundLayers(normalized.backgroundLayers);
              const decorLayers = await loadDecorLayers(normalized.decor);
              if (!isCurrent() || disposed) return false;
              setLevelAssets(backgroundLayers, decorLayers);
              setCurrentLevelMetadata({
                id: targetLevel.id,
                name: game.getLevelName().trim() || targetLevel.name || targetLevel.id,
                description: game.getLevelDescription().trim() || targetLevel.description || '',
                author: isRecord(levelObj) && typeof levelObj.author === 'string' ? levelObj.author : (targetLevel.author ?? ''),
              });
            } else {
              // No loadLevel: the game keeps its previous level, and assets keep its geometry.
              reportLoadFailure(`Failed to fetch ${levelUrl}: HTTP ${levelResp.status}. Loading default background and no level data.`);
              const fallback = await loadBackgroundLayers([DEFAULT_BACKGROUND_LAYER]);
              if (!isCurrent() || disposed) return false;
              setLevelAssets(fallback, EMPTY_DECOR_LAYERS);
              setCurrentLevelMetadata(manifestMetadata);
            }
          } catch (err) {
            if (!isCurrent() || disposed) return false;
            reportLoadFailure('Error loading level (invalid JSON syntax, or a background texture failed to load). Falling back to the default background.', err);
            const fallback = await loadBackgroundLayers([DEFAULT_BACKGROUND_LAYER]);
            if (!isCurrent() || disposed) return false;
            setLevelAssets(fallback, EMPTY_DECOR_LAYERS);
            setCurrentLevelMetadata(manifestMetadata);
          }
          return true;
        };
        await loadManifest();
        setFinishedCount(completedCount(levelsRef.current, progressRef.current));
        // Boot where the player left off: the first level not yet finished (the first entry when all are).
        await loadLevelData(startingLevel(levelsRef.current, progressRef.current)?.id, false);
        if (disposed) return;

        // Reload function for rapid iteration (R key, level select, digits, overlay buttons)
        reloadLevelRef.current = async (targetLevelId?: string, cacheBust: boolean = false, restart: boolean = false) => {
          try {
            // A load that a newer one replaced leaves the pause alone: the newer one resumes when it lands.
            if (await loadLevelData(targetLevelId, cacheBust, restart)) setPhase(pauseRef.current.resume());
          } catch (e) {
            console.warn('Failed to reload level:', e);
          }
        };
        gameInstanceRef.current = game;

        // Level-authoring overlay: cursor -> world coordinates and the options handed to the renderer.
        const authoringOverlay = (frame: FrameState): AuthoringOverlay | null => {
          const state = authoringRef.current;
          if (!state.grid && !state.hud) {
            snappedCursorRef.current = null;
            return null;
          }
          const camera = frame.camera;
          const gridStep = GRID_STEPS[state.gridStepIndex];
          const view = viewSize(canvas.width, canvas.height);
          const mouse = mouseRef.current;
          const world = mouse ? screenToWorld(mouse.u, mouse.v, camera, view) : null;
          const snapped = world ? snapToGrid(world, gridStep) : null;
          snappedCursorRef.current = snapped;
          if (state.hud) {
            const f = (n: number) => n.toFixed(2);
            setText(authoringInfoRef.current, [
              `AUTHORING  grid ${state.grid ? gridStep : 'off'}`,
              world ? `mouse  ${f(world.x)}, ${f(world.y)}` : 'mouse  (off canvas)',
              snapped ? `snap   ${f(snapped.x)}, ${f(snapped.y)}` : 'snap   -',
              `camera ${f(camera.x)}, ${f(camera.y)}`,
              `view   x ${f(camera.x - view.x / 2)}..${f(camera.x + view.x / 2)}  y ${f(camera.y - view.y / 2)}..${f(camera.y + view.y / 2)}`,
            ].join('\n'));
          }
          return { grid: state.grid, gridStep, strongOutlines: state.hud, snapMarker: state.hud ? snapped : null };
        };

        // Ability overlay: markup is rendered once below, the loop fills it in (no React state per frame).
        const writeAbilityHud = createAbilityHudWriter(abilityHudRef.current!);

        stopLoop = startGameLoop({
          module: wasmModule,
          game,
          renderer,
          input,
          assets,
          paused: () => pauseRef.current.isPaused(),
          beforeFrame: applyPendingSize,
          overlay: authoringOverlay,
          cullDebug: () => cullDebugRef.current,
          afterDraw: (frame) => {
            writeAbilityHud(frame);
            if (cullDebugRef.current) setText(cullInfoRef.current, formatCullStats(renderer.getCullStats()));
          },
        });
        setBoot({ phase: 'ready' });
      } catch (error) {
        console.error("Failed to initialize game:", error);
        if (!disposed) setBoot({ phase: 'error', message: error instanceof Error ? error.message : String(error) });
      }
    };

    initializeAndRun();

    return () => {
      disposed = true;
      stopObservingSize();
      stopLoop?.();
      rendererInstance?.dispose();
      input.dispose();
      reloadLevelRef.current = null;
      gameInstanceRef.current = null;
      if (gameInstance) gameInstance.delete();
    };
  }, []);

  // Keyboard play happens on the canvas: after a click on any other control (dropdown, slider, buttons) focus goes back
  // there, so a later arrow key or Space is not also handled by that control. (KeyboardInput additionally cancels the
  // browser's default action for the game keys, whatever has focus.)
  const focusCanvas = () => canvasRef.current?.focus({ preventScroll: true });

  const resume = () => {
    setPhase(pauseRef.current.resume());
    focusCanvas();
  };

  const resetProgress = () => {
    clearProgress(browserStorage());
    progressRef.current = emptyProgress();
    setFinishedCount(0);
    void reloadLevelRef.current?.(levelsRef.current[0]?.id, false, true);
    focusCanvas();
  };

  // Only read on the complete screen: where it leads, and nowhere past the last level (no wrap-around).
  const route = resolveNextLevel(availableLevels, currentLevelId);

  const overlayButton: React.CSSProperties = { padding: '8px 14px', borderRadius: 6, border: '1px solid #0ff', background: '#022', color: '#0ff', cursor: 'pointer' };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newVolume = parseFloat(e.target.value);
    setVolume(newVolume);
    audioManagerRef.current?.setVolume(newVolume);
  };

  const buttonStyle: React.CSSProperties = { background: 'rgba(0,0,0,0.75)', color: '#0ff', border: '1px solid #0ff', borderRadius: 4, padding: '2px 6px', fontSize: 11, fontFamily: 'monospace', cursor: 'pointer' };

  const canvasStyle: React.CSSProperties = {
    width: '100%', height: '100%', backgroundColor: '#000',
    // The backing store follows this box (see observeCanvasSize), so it must not also size the box. In flow, the
    // canvas's intrinsic size (= backing store) raises the flex item's minimum height, the box grows, the backing
    // store follows, and so on. Out of flow it contributes nothing to its parent's size.
    position: 'absolute', top: 0, left: 0,
    borderRadius: '8px', boxShadow: '0 0 20px rgba(0, 170, 255, 0.5)',
    border: '2px solid var(--primary-color)',
    // Focusable by script and by click (tabIndex -1), with no ring: it is the game surface, not a control.
    outline: 'none',
  };

  // Track the cursor as a fraction of the canvas content box so it stays correct however the canvas is stretched.
  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = e.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const u = (e.clientX - rect.left - canvas.clientLeft) / canvas.clientWidth;
    const v = (e.clientY - rect.top - canvas.clientTop) / canvas.clientHeight;
    mouseRef.current = u >= 0 && u <= 1 && v >= 0 && v <= 1 ? { u, v } : null;
  };

  return (
    <div style={{ width: '100%', height: '100%', position: 'relative' }}>
      <canvas
        ref={canvasRef}
        tabIndex={-1}
        style={canvasStyle}
        onMouseMove={handleCanvasMouseMove}
        onMouseLeave={() => { mouseRef.current = null; }}
      />
      <div style={{ position: 'absolute', top: '10px', right: '10px', zIndex: 10, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
        <select
          value={currentLevelId}
          onChange={(e) => { void reloadLevelRef.current?.(e.target.value, false); focusCanvas(); }}
          style={{
            background: 'rgba(0,0,0,0.75)',
            color: '#0ff',
            border: '1px solid #0ff',
            borderRadius: '4px',
            padding: '3px 6px',
            fontSize: '12px',
            fontFamily: 'monospace',
          }}
        >
          {availableLevels.map((level, index) => (
            <option key={level.id} value={level.id}>
              {index + 1}. {level.name ?? level.id}
            </option>
          ))}
        </select>
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={volume}
          onChange={handleVolumeChange}
          onPointerUp={focusCanvas}
        />
        <button
          type="button"
          data-testid="reset-progress"
          onClick={resetProgress}
          title="Forget finished levels and checkpoints, and start again from the first level"
          style={buttonStyle}
        >
          Reset progress ({finishedCount}/{availableLevels.length})
        </button>
        {audioStatus.pending && (
          <div data-testid="audio-status" role="status" style={{ fontSize: 11, fontFamily: 'monospace', color: '#0ff', opacity: 0.7 }}>Loading sounds…</div>
        )}
        {!audioStatus.pending && audioStatus.failed.length > 0 && (
          <div data-testid="audio-status" role="status" style={{ fontSize: 11, fontFamily: 'monospace', color: '#fb0' }}>
            Sounds unavailable: {audioStatus.failed.join(', ')}
          </div>
        )}
        <div style={{ fontSize: '11px', opacity: 0.7, fontFamily: 'monospace', color: '#0ff' }}>
          Esc: pause • 1-9: switch map • R: restart map • C: switch dog • E: ability<br />G: grid (Shift+G: spacing) • H: authoring mode (P: copy platform) • K: cull debug
        </div>
      </div>
      <div style={{ position: 'absolute', left: '10px', top: '10px', zIndex: 30, color: '#0ff', background: 'rgba(0,0,0,0.6)', padding: '6px', fontFamily: 'monospace', fontSize: '12px', borderRadius: '4px', maxWidth: '45%' }}>
        <div style={{ fontWeight: 700 }}>{currentLevelMetadata.name}</div>
        {currentLevelMetadata.description && (
          <div style={{ opacity: 0.85, marginTop: 2 }}>{currentLevelMetadata.description}</div>
        )}
        {currentLevelMetadata.author && (
          <div style={{ opacity: 0.75, marginTop: 2 }}>by {currentLevelMetadata.author}</div>
        )}
        {/* Character, ability and cooldown bar: written by the game loop, not React. */}
        <AbilityHud rootRef={abilityHudRef} />
      </div>
      {cullDebug && (
        <div
          ref={cullInfoRef}
          data-testid="cull-hud"
          style={{
            position: 'absolute', right: '10px', bottom: '44px', zIndex: 30, color: '#f80', background: 'rgba(0,0,0,0.75)',
            padding: '6px 8px', fontFamily: 'monospace', fontSize: '12px', borderRadius: '4px', whiteSpace: 'pre', pointerEvents: 'none',
          }}
        />
      )}
      {authoring.hud && (
        <div
          data-testid="authoring-hud"
          style={{
            position: 'absolute', left: '10px', bottom: '44px', zIndex: 30, color: '#ff0', background: 'rgba(0,0,0,0.75)',
            padding: '6px 8px', fontFamily: 'monospace', fontSize: '12px', borderRadius: '4px', whiteSpace: 'pre', pointerEvents: 'none',
          }}
        >
          <div ref={authoringInfoRef} />
          {copyNote && <div style={{ color: '#f0f', marginTop: 4 }}>{copyNote}</div>}
        </div>
      )}
      {import.meta.env.DEV && levelIssues && (
        <div
          role="status"
          style={{
            position: 'absolute', left: '50%', top: '10px', transform: 'translateX(-50%)', zIndex: 31,
            maxWidth: '40%', color: '#fff', background: levelIssues.errors > 0 ? 'rgba(160,20,20,0.9)' : 'rgba(150,100,0,0.9)',
            padding: '6px 10px', fontFamily: 'monospace', fontSize: '11px', borderRadius: '4px', pointerEvents: 'none',
          }}
        >
          <div style={{ fontWeight: 700 }}>
            Level loaded with {levelIssues.errors} error{levelIssues.errors === 1 ? '' : 's'}, {levelIssues.warnings} warning{levelIssues.warnings === 1 ? '' : 's'} — see console
          </div>
          {levelIssues.first && <div style={{ opacity: 0.9, marginTop: 2, wordBreak: 'break-word' }}>{levelIssues.first}</div>}
        </div>
      )}
      <div style={{ position: 'absolute', left: '10px', bottom: '10px', zIndex: 30, color: '#0ff', background: 'rgba(0,0,0,0.6)', padding: '6px', fontFamily: 'monospace', fontSize: '11px', borderRadius: '4px' }}>
        level: {currentLevelMetadata.id} ({currentLevelId})
      </div>
      {boot.phase !== 'ready' && (
        <div
          data-testid="boot-overlay"
          role={boot.phase === 'error' ? 'alert' : 'status'}
          style={{
            position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 40,
            backgroundColor: 'rgba(0, 0, 0, 0.85)', color: '#0ff', fontFamily: 'monospace',
            display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center',
          }}
        >
          {boot.phase === 'loading' ? (
            <div style={{ fontSize: '1.2rem' }}>Loading…</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, maxWidth: '60%' }}>
              <div style={{ fontSize: '1.2rem', color: '#f66' }}>The game could not start</div>
              <div style={{ fontSize: 12, opacity: 0.85, wordBreak: 'break-word' }}>{boot.message}</div>
              <button type="button" data-testid="boot-retry" onClick={() => window.location.reload()} style={overlayButton}>Reload page</button>
            </div>
          )}
        </div>
      )}
      {phase === 'paused' && (
        <div
          data-testid="pause-overlay"
          style={{
            position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.55)', color: '#fff',
            display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 20,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, fontSize: '1.6rem' }}>
            <div>Paused</div>
            <button type="button" onClick={resume} style={overlayButton}>Resume (Esc)</button>
          </div>
        </div>
      )}
      {phase === 'complete' && (
        <div
          data-testid="level-complete"
          style={{
            position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.8)', color: '#fff',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '2rem', zIndex: 20
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
            <div>Level Complete!</div>
            {route.kind === 'end' && (
              <div data-testid="route-end" style={{ fontSize: '1rem', opacity: 0.85 }}>That&apos;s the end of the route.</div>
            )}
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                data-testid="complete-reload"
                onClick={() => { void reloadLevelRef.current?.(currentLevelId, true, true); }}
                style={overlayButton}
              >
                Reload
              </button>
              {route.kind === 'next' && (
                <button
                  type="button"
                  data-testid="complete-next"
                  onClick={() => { void reloadLevelRef.current?.(route.level.id, false); }}
                  style={{ ...overlayButton, background: '#044' }}
                >
                  Next
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default GameCanvas;
