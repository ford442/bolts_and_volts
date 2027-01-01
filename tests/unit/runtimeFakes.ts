/**
 * Fake ports for `GameRuntime` (src/game/runtime/ports.ts): a scripted `Game`, a renderer and audio that only record,
 * an in-memory page, storage and file server. The loop is the real `startGameLoop`, driven frame by frame by
 * stubbing `requestAnimationFrame` (`harness().frames(n)`).
 */
import { vi } from 'vitest';
import type { E2eHook } from '../../src/game/e2eHook';
import { startGameLoop } from '../../src/game/loop';
import { GameRuntime } from '../../src/game/runtime/GameRuntime';
import type { GamePort, RuntimePorts } from '../../src/game/runtime/ports';
import type { RuntimeSurface } from '../../src/game/runtime/types';
import { FRAME } from '../../src/game/snapshot';
import type { TextureObject } from '../../src/gl/textures';
import type { CoreLevel } from '../../src/lib/levelData';

const NO_RESULTS = { ticks: 0, respawns: 0, collected: 0, collectibles: 0 };
export type Results = typeof NO_RESULTS;

export class FakeGame implements GamePort {
  loaded: CoreLevel[] = [];
  restored: number[] = [];
  updates = 0;
  deleted = false;
  /** Fire the level-complete callback on this many updates after a load (a scratch game playing a replay). */
  completeAfter: number | null = null;
  private sinceLoad = 0;
  private onSound: ((name: string) => void) | null = null;
  private onComplete: ((results: Results) => void) | null = null;
  private onCheckpoint: ((index: number) => void) | null = null;
  private onDialogue: ((index: number) => void) | null = null;

  loadLevel(level: CoreLevel) { this.loaded.push(level); this.sinceLoad = 0; }
  restoreCheckpoint(index: number) {
    this.restored.push(index);
    return index < (this.loaded.at(-1)?.checkpoints?.length ?? 0);
  }
  getLevelName() { return this.loaded.at(-1)?.name ?? ''; }
  getLevelDescription() { return ''; }
  handleInput() {}
  update() {
    this.updates++;
    if (++this.sinceLoad === this.completeAfter) this.complete({ ...NO_RESULTS, ticks: this.sinceLoad });
  }
  captureFrame() { return FRAME.HEADER_SIZE; }
  framePtr() { return 0; }
  setSoundCallback(callback: (name: string) => void) { this.onSound = callback; }
  setLevelCompleteCallback(callback: (results: Results) => void) { this.onComplete = callback; }
  setCheckpointCallback(callback: (index: number) => void) { this.onCheckpoint = callback; }
  setDialogueCallback(callback: (index: number) => void) { this.onDialogue = callback; }
  delete() { this.deleted = true; }

  complete(results: Partial<Results> = {}) { this.onComplete?.({ ...NO_RESULTS, ticks: this.updates, ...results }); }
  reachCheckpoint(index: number) { this.onCheckpoint?.(index); }
  talk(index: number) { this.onDialogue?.(index); }
  playSound(name: string) { this.onSound?.(name); }
  /** Name of each level loaded, in order. */
  get names() { return this.loaded.map((level) => level.name); }
}

const box = (x: number) => ({ position: { x, y: 0 }, size: { x: 1, y: 1 } });
export const levelJson = (name: string) => ({
  name,
  spawn: { x: 0, y: 0 },
  platforms: [{ position: { x: 0, y: -2 }, size: { x: 8, y: 1 } }],
  goals: [box(3)],
  checkpoints: [box(1), box(2)],
  dialogue: [{ ...box(1), text: `Hello from ${name}`, speaker: 'Volts' }],
});

/** a -> b ends the route; c names a level that is not in the manifest. */
export const MANIFEST = {
  levels: [
    { id: 'a', file: 'a.json', name: 'Alpha', next: 'b' },
    { id: 'b', file: 'b.json', name: 'Beta' },
    { id: 'c', file: 'c.json', name: 'Gamma', next: 'ghost' },
  ],
};

export type HarnessOptions = {
  search?: string;
  hash?: string;
  editMode?: boolean;
  /** Seed for `localStorage` (kept and shared by every runtime of this harness). */
  storage?: Record<string, string>;
  /** Served files by path under the page root; `undefined` removes a default (a 404). */
  files?: Record<string, unknown>;
  failedSounds?: string[];
  loadModule?: () => Promise<void>;
};

export const harness = (options: HarnessOptions = {}) => {
  const files: Record<string, unknown> = {
    'levels/manifest.json': MANIFEST,
    'levels/a.json': levelJson('Alpha'),
    'levels/b.json': levelJson('Beta'),
    'levels/c.json': levelJson('Gamma'),
    'audio/sfx.json': { version: 1, sounds: { jump: { file: 'jump.mp3' } } },
    ...options.files,
  };
  const requests: string[] = [];
  const held = new Map<string, (() => void)[]>();
  const holding = new Set<string>();

  const data = new Map(Object.entries(options.storage ?? {}));
  const games: FakeGame[] = [];
  let scratchCompletesAfter: number | null = null;
  const HEAPF32 = new Float32Array(FRAME.HEADER_SIZE);
  class Game extends FakeGame {
    constructor() {
      super();
      this.completeAfter = scratchCompletesAfter;
      games.push(this);
    }
  }

  const audio = {
    volume: [] as number[], sounds: [] as string[], music: [] as string[], resumed: 0, disposed: 0, created: 0,
  };
  const renderer = { disposed: 0, sizes: [] as unknown[], draws: 0, created: 0 };
  const devices = { polls: 0, released: 0, disposed: 0, live: 0 };
  const hidden = new Set<() => void>();
  const hashListeners = new Set<() => void>();
  const sizeListeners = new Set<(size: { width: number; height: number; pixelRatio: number }) => void>();
  const page = { search: options.search ?? '', hash: options.hash ?? '', reloads: 0, hook: null as E2eHook | null };
  let loops = 0;

  // The real loop, frame by frame: `requestAnimationFrame` only records the callback.
  const frameCallbacks = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  let time = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frameCallbacks.set(++frameId, callback); return frameId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frameCallbacks.delete(id); });

  const ports: RuntimePorts = {
    loadModule: async () => {
      await options.loadModule?.();
      return { HEAPF32, Game };
    },
    createRenderer: () => {
      renderer.created++;
      return {
        drawScene: () => { renderer.draws++; },
        isContextLost: () => false,
        onContextChange: () => () => {},
        resize: (size) => { renderer.sizes.push(size); },
        loadTexture: async () => ({ width: 64, height: 64 }) as TextureObject,
        loadEntityAtlas: async () => {},
        getCullStats: () => { throw new Error('cull debug is off'); },
        dispose: () => { renderer.disposed++; },
      };
    },
    createAudio: () => {
      audio.created++;
      return {
        setVolume: (volume) => { audio.volume.push(volume); },
        playSfx: (name) => { audio.sounds.push(name); },
        loadSfxBank: async () => ({ failed: options.failedSounds ?? [] }),
        playMusic: async (url) => { audio.music.push(url); },
        resumeContext: async () => { audio.resumed++; },
        dispose: () => { audio.disposed++; },
      };
    },
    createDevices: () => {
      devices.live++;
      return {
        poll: () => { devices.polls++; },
        releaseGamepads: () => { devices.released++; },
        dispose: () => { devices.disposed++; devices.live--; },
      };
    },
    startLoop: (loopOptions) => {
      loops++;
      const stop = startGameLoop(loopOptions);
      return () => { loops--; stop(); };
    },
    fetch: async (url) => {
      requests.push(url);
      const path = url.replace(/^\.?\//, '').replace(/\?.*$/, '');
      if (holding.has(path)) await new Promise<void>((resolve) => held.set(path, [...(held.get(path) ?? []), resolve]));
      const file = files[path];
      if (file === undefined) return { ok: false, status: 404, json: () => Promise.reject(new Error('no body')) };
      return { ok: true, status: 200, json: async () => structuredClone(file) };
    },
    storage: {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => { data.set(key, value); },
      removeItem: (key) => { data.delete(key); },
    },
    clock: { now: () => 1234 },
    page: {
      search: () => page.search,
      hash: () => page.hash,
      reload: () => { page.reloads++; },
      onHidden: (listener) => { hidden.add(listener); return () => { hidden.delete(listener); }; },
      onHashChange: (listener) => { hashListeners.add(listener); return () => { hashListeners.delete(listener); }; },
      observeCanvasSize: (_canvas, onSize) => { sizeListeners.add(onSize); return () => { sizeListeners.delete(onSize); }; },
      setTestHook: (hook) => { page.hook = hook; },
    },
  };

  const surface: RuntimeSurface = {
    canvas: {} as HTMLCanvasElement,
    abilityHud: () => null,
    cullReadout: () => null,
    authoringOverlay: () => null,
    cullDebug: () => false,
  };

  const frames = (count: number) => {
    for (let i = 0; i < count; i++) {
      const callbacks = [...frameCallbacks.values()];
      frameCallbacks.clear();
      time += 1000 / 60;
      for (const callback of callbacks) callback(time);
    }
  };

  const create = () => new GameRuntime(ports, { editMode: options.editMode });

  return {
    ports, surface, create, frames, requests, data, games, audio, renderer, devices, page,
    get loops() { return loops; },
    /** The live `Game`, the ghost's, then any scratch game (in order of creation). */
    get game() { return games[0]; },
    get ghost() { return games[1]; },
    scratchGamesCompleteAfter: (ticks: number) => { scratchCompletesAfter = ticks; },
    hideTab: () => { for (const listener of hidden) listener(); },
    changeHash: (hash: string) => { page.hash = hash; for (const listener of hashListeners) listener(); },
    resize: (size: { width: number; height: number; pixelRatio: number }) => { for (const listener of sizeListeners) listener(size); },
    listenerCount: () => hidden.size + hashListeners.size + sizeListeners.size,
    /** Keep requests for this file unanswered until `release`. */
    hold: (path: string) => { holding.add(path); },
    release: (path: string) => {
      holding.delete(path);
      for (const resolve of held.get(path) ?? []) resolve();
      held.delete(path);
    },
    /** A runtime started and up to its first frame. */
    boot: async () => {
      const runtime = create();
      const stop = runtime.start(surface);
      await vi.waitFor(() => { if (runtime.getState().boot.phase === 'loading') throw new Error('booting'); });
      frames(1);
      return { runtime, stop, state: () => runtime.getState() };
    },
  };
};

/** Let resolved promises run their continuations. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
