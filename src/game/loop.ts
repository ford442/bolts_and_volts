import type { Renderer } from '../gl/renderer';
import { emptyScene, type BackgroundLayer, type DecorLayers, type OverlayQuad, type Scene, type SceneEntities, type ScenePartner } from '../gl/scene';
import { NO_TINT } from '../gl/sprites';
import type { TextureObject } from '../gl/textures';
import { VIEW_WORLD_WIDTH, type AuthoringOverlay } from '../lib/authoring';
import type { Game, GameModule, Platform } from '../wasm/loader';
import type { CorePlatform } from '../lib/levelData';
import type { InputSource } from './actions';
import { characterPresentation, GHOST_TINT } from './characters';
import { interpolateFrame, interpolationAlpha, RefreshDetector } from './interpolation';
import { bitsToInput } from './replay';
import { createFrameState, readFrame, viewFrame, type FrameState, type MoverView } from './snapshot';
import { FIXED_STEP, MAX_STEPS_PER_FRAME } from './timing';

export { FIXED_STEP, MAX_STEPS_PER_FRAME };

/**
 * Add `elapsedSeconds` of real time to the accumulator and return how many fixed ticks to run now plus the
 * leftover (in [0, FIXED_STEP) unless the cap was hit, in which case the backlog is discarded).
 *
 * `paused` runs no ticks and banks no time: the elapsed time is dropped (not added up for later), so resuming does
 * not replay it as a burst. The leftover from before the pause is kept.
 */
export const advanceAccumulator = (accumulator: number, elapsedSeconds: number, paused = false): { steps: number; accumulator: number } => {
  if (paused) return { steps: 0, accumulator };
  let acc = accumulator + Math.max(0, elapsedSeconds);
  // Tolerate float error so an exact multiple of FIXED_STEP is not split into n-1 steps plus a near-full remainder.
  const eps = 1e-9;
  let steps = Math.floor((acc + eps) / FIXED_STEP);
  if (steps >= MAX_STEPS_PER_FRAME) {
    steps = MAX_STEPS_PER_FRAME;
    acc = 0;
  } else {
    acc = Math.max(0, acc - steps * FIXED_STEP);
  }
  return { steps, accumulator: acc };
};

/** Level-dependent draw inputs. Mutated in place by level loading; read once per frame. */
export type SceneAssets = {
  playerTexture: TextureObject;
  platformTexture: TextureObject;
  backgroundLayers: BackgroundLayer[];
  decorLayers: DecorLayers;
  /**
   * The level's geometry, exactly as passed to `Game::loadLevel` (the snapshot does not carry it). Replace these
   * together with every `loadLevel`, or they stop matching what the simulation collides with. The loop overwrites
   * the `position` of each moving platform every frame with the one in the snapshot (`applyMovers`).
   */
  platforms: CorePlatform[];
  /** Index-aligned with `platforms`. */
  platformVisualFlags: boolean[];
  goals: Platform[];
  /** Triggers, static like goals. */
  launchers: Platform[];
};

/**
 * Move each moving platform in `platforms` to where the snapshot says it is (in place, no allocation). An index past
 * the end is ignored: the frame belongs to a level whose geometry has not been handed over yet.
 */
export const applyMovers = (movers: readonly MoverView[], platforms: Platform[]): void => {
  for (const mover of movers) {
    const platform = platforms[mover.index];
    if (!platform) continue;
    platform.position.x = mover.position.x;
    platform.position.y = mover.position.y;
  }
};

/** What the loop needs from the renderer (narrow, so tests can pass a fake). */
export type LoopRenderer = Pick<Renderer, 'drawScene' | 'isContextLost' | 'onContextChange'>;

export type GameLoopOptions = {
  module: GameModule;
  game: Game;
  renderer: LoopRenderer;
  /** The keys of each tick, from every device (`Actions`). Its latched presses are dropped while paused. */
  input: InputSource;
  assets: SceneAssets;
  /** Runs first every frame (e.g. apply a pending canvas resize, which must happen right before drawing). */
  beforeFrame?: () => void;
  /**
   * Read the devices that cannot push (a gamepad is polled): once per frame, before the frame's ticks, while paused too
   * (a button may be what resumes the game).
   */
  pollInputs?: () => void;
  /** Before each tick, with the keys it is about to run (the replay recorder). */
  beforeTick?: (bits: number) => void;
  /**
   * A second game replaying a recorded run beside this one (the ghost): `tick()` after each tick of the main game, so
   * the two stay in step, and `capture()` once per frame for its state to draw (null: nothing to draw).
   * `previous()` is its state from before its last tick, for interpolation.
   */
  ghost?: { tick(): void; capture(): FrameState | null; previous?(): FrameState | null };
  /**
   * Read every frame: whether to interpolate between ticks on a display faster than 60 Hz (`auto`, the default) or
   * always draw the newest state (`off`).
   */
  motion?: () => 'auto' | 'off';
  /**
   * Read every frame, and again before each tick. While true the simulation is not touched (no `handleInput`, no
   * `update`), but the last snapshot is still drawn, so the frame stays on screen under an overlay. A tick that sets
   * it (the level-complete callback) also stops the rest of that frame's ticks.
   */
  paused?: () => boolean;
  /** Authoring overlay for this frame, from the freshly read snapshot. */
  overlay?: (frame: FrameState) => AuthoringOverlay | null;
  cullDebug?: () => boolean;
  /**
   * The last word on the scene before it is drawn, every frame (the level editor draws its draft this way): the scene
   * has just been filled from the snapshot and `assets`, and anything replaced here is put back on the next frame.
   */
  decorate?: (scene: Scene, frame: FrameState) => void;
  /** After drawing: HUD text etc. Must not call React `setState` — it runs at display refresh rate. */
  afterDraw?: (frame: FrameState) => void;
};

const NO_QUADS: readonly OverlayQuad[] = [];

/**
 * Owns `requestAnimationFrame`: fixed-step simulation, one snapshot read, one `drawScene` per frame (also while
 * `paused`, which only stops the simulation). Returns a stop function.
 *
 * A lost WebGL context pauses the whole loop (simulation included, so the game does not run on unseen); the renderer's
 * `restored` resumes it with a fresh clock, so the paused time is not replayed as a burst of ticks.
 */
export const startGameLoop = (options: GameLoopOptions): (() => void) => {
  const { module, game, renderer, input, assets } = options;
  const frame = createFrameState();
  // The state before the last tick run, to interpolate from. Kept across frames that run no tick.
  const before = createFrameState();
  let hasBefore = false;
  const refresh = new RefreshDetector();
  // One scene for every frame: the snapshot's arrays and objects are refilled in place by readFrame, so pointing at
  // them once is enough; the rest is refreshed per frame from `assets` (a level load replaces its arrays).
  const scene: Scene = emptyScene();
  const entities: SceneEntities = {
    hazards: frame.hazards,
    payloads: frame.payloads,
    terminals: frame.terminals,
    doors: frame.doors,
    plates: frame.plates,
    crates: frame.crates,
    collectibles: frame.collectibles,
    cats: frame.cats,
  };
  const partners: ScenePartner[] = [];
  const ghosts: ScenePartner[] = [];
  const heldKeys = bitsToInput(0);
  let accumulator = 0;
  let lastTime: number | null = null;
  let rafId = 0;
  let scheduled = false;
  let stopped = false;

  const schedule = () => {
    if (stopped || scheduled || renderer.isContextLost()) return;
    scheduled = true;
    rafId = requestAnimationFrame(tick);
  };
  const pause = () => {
    if (scheduled) cancelAnimationFrame(rafId);
    scheduled = false;
  };

  const capture = (out: FrameState) => {
    const length = game.captureFrame();
    // Re-read HEAPF32 every time: memory growth replaces it and detaches the old buffer.
    readFrame(viewFrame(module.HEAPF32, game.framePtr(), length), out);
  };

  const tick = (timestamp: number) => {
    scheduled = false;
    if (stopped || renderer.isContextLost()) return;
    options.beforeFrame?.();
    options.pollInputs?.();

    const elapsed = lastTime === null ? 0 : (timestamp - lastTime) / 1000;
    lastTime = timestamp;
    refresh.sample(elapsed);
    const isPaused = options.paused?.() ?? false;
    const advanced = advanceAccumulator(accumulator, elapsed, isPaused);
    accumulator = advanced.accumulator;
    // A press made while paused is not played when the game resumes.
    if (isPaused) input.discard();
    for (let i = 0; i < advanced.steps; i++) {
      if (options.paused?.()) break;
      const bits = input.poll();
      options.beforeTick?.(bits);
      capture(before);
      hasBefore = true;
      game.handleInput(bitsToInput(bits, heldKeys));
      game.update(FIXED_STEP);
      options.ghost?.tick();
    }

    // Captured again even when no tick ran: a level load or restore happens between frames.
    capture(frame);
    const smooth = (options.motion?.() ?? 'auto') === 'auto' && refresh.isHighRefresh();
    const alpha = interpolationAlpha(accumulator);
    if (smooth && hasBefore) interpolateFrame(before, frame, alpha);
    applyMovers(frame.movers, assets.platforms);

    // Linked to the snapshot's objects (refilled in place by readFrame) every frame, so whatever `decorate` replaced
    // last frame is back.
    scene.camera = frame.camera;
    scene.viewWidth = VIEW_WORLD_WIDTH;
    scene.entities = entities;
    scene.brokenPlatforms = frame.broken;
    scene.partners = partners;
    scene.ghosts = ghosts;
    scene.particles = frame.particles;
    scene.player.position = frame.player.position;
    scene.player.size = frame.player.size;
    scene.player.animation = frame.anim;
    scene.quads = NO_QUADS;
    scene.backgroundLayers = assets.backgroundLayers;
    scene.decorLayers = assets.decorLayers;
    scene.platforms = assets.platforms;
    scene.platformVisualFlags = assets.platformVisualFlags;
    scene.platformTexture = assets.platformTexture;
    scene.goals = assets.goals;
    scene.launchers = assets.launchers;
    scene.player.texture = assets.playerTexture;
    scene.player.tint = characterPresentation(frame.character).tint;
    scene.player.abilityState = frame.abilityState;
    scene.player.character = frame.character;
    partners.length = frame.partners.length;
    for (let i = 0; i < frame.partners.length; i++) {
      const dog = frame.partners[i];
      // The snapshot's objects are reused across frames, so only the scalars need refreshing once linked.
      const p = (partners[i] ??= { position: dog.position, size: dog.size, animation: dog.anim, tint: NO_TINT, abilityState: 0, character: 0 });
      p.tint = characterPresentation(dog.character).tint;
      p.abilityState = dog.abilityState;
      p.character = dog.character;
    }
    const ghostFrame = options.ghost?.capture() ?? null;
    const ghostBefore = ghostFrame && smooth ? options.ghost?.previous?.() : null;
    if (ghostFrame && ghostBefore) interpolateFrame(ghostBefore, ghostFrame, alpha);
    if (ghostFrame) {
      const count = 1 + ghostFrame.partners.length;
      ghosts.length = count;
      for (let i = 0; i < count; i++) {
        const dog = i === 0
          ? { position: ghostFrame.player.position, size: ghostFrame.player.size, anim: ghostFrame.anim, character: ghostFrame.character, abilityState: ghostFrame.abilityState }
          : ghostFrame.partners[i - 1];
        // Linked once, like the partners: the snapshot's objects are reused, so only the scalars need refreshing.
        const g = (ghosts[i] ??= { position: dog.position, size: dog.size, animation: dog.anim, tint: GHOST_TINT, abilityState: 0, character: 0 });
        g.position = dog.position;
        g.size = dog.size;
        g.animation = dog.anim;
        g.abilityState = dog.abilityState;
        g.character = dog.character;
      }
    } else {
      ghosts.length = 0;
    }
    scene.authoring = options.overlay?.(frame) ?? null;
    scene.cullDebug = options.cullDebug?.() ?? false;
    options.decorate?.(scene, frame);
    renderer.drawScene(scene);
    options.afterDraw?.(frame);
    schedule();
  };

  const stopListening = renderer.onContextChange((status) => {
    if (status === 'lost') {
      pause();
      return;
    }
    lastTime = null;
    accumulator = 0;
    schedule();
  });

  schedule();
  return () => {
    stopped = true;
    pause();
    stopListening();
  };
};
