import type { Page } from '@playwright/test';
import { FRAME } from '../../src/game/snapshot';
import { levelHash } from '../../src/game/replay';
import { DEFAULT_PLATFORMS, normalizeLevelData } from '../../src/lib/levelData';

/** What the stub exposes on `window.__stub` for tests (see `wasmStubSource`). */
export type StubHooks = {
  updates: number;
  restored: number[];
  /** Number of swap presses: `handleInput` calls whose `swap` went from false to true. */
  switches: number;
  /** The last `handleInput` argument: the keys the loop reported as held. */
  input: { left: boolean; right: boolean; jump: boolean; abilityKey: boolean; swap: boolean } | null;
  /** The level hash of each blob passed to `loadLevel`, in order (the simulation always holds the last one): see `hashOf`. */
  loaded: string[];
  /** Fire the level-complete callback with these mission results (zeros by default). */
  completeLevel: (results?: { ticks: number; respawns: number; collected: number; collectibles: number }) => void;
  reachCheckpoint: (index: number) => void;
  /** Fire the dialogue callback for box `index` (lines come from the level JSON's `dialogue`). */
  triggerDialogue: (index: number) => void;
};
declare global {
  interface Window { __stub: StubHooks }
}

type V = { x: number; y: number };
type Box = { position: V; size: V };

export type StubScene = {
  levelName: string;
  levelDescription?: string;
  player?: V;
  camera?: V;
  platforms?: Box[];
  goals?: Box[];
  /** The level's `spawn`: without one a level cannot be recorded as a replay. */
  spawn?: V;
  /** The level's dialogue boxes (`text`, optional `speaker`). */
  dialogue?: (Box & { text: string; speaker?: string })[];
  /** Starting character (0 = Bolts, 1 = Volts); a swap press in `handleInput` toggles it. */
  character?: number;
  /** `AbilityState` (0 ready, 1 active, 2 cooldown) and the cooldown fraction reported in the snapshot. */
  abilityState?: number;
  abilityCooldown?: number;
  /** Drain `abilityCooldown` by 0.01 on every captureFrame (wrapping at 0), so the HUD bar changes every frame. */
  drainingAbility?: boolean;
};

/**
 * Source for a fake `src/wasm/main.js`: a static scene served through the same snapshot protocol as the real
 * module (`captureFrame` packs into `HEAPF32`, `framePtr` gives its byte address). Layout from FRAME. Like the
 * real snapshot it carries no platforms or goals: those reach the renderer from the level JSON (`stubLevel`).
 */
export const wasmStubSource = (scene: StubScene): string => `
  const F = ${JSON.stringify(FRAME)};
  const scene = ${JSON.stringify({ player: { x: -3, y: 1 }, camera: { x: 0, y: 0 }, character: 0, abilityState: 0, abilityCooldown: 0, ...scene })};
  const HEAPF32 = new Float32Array(4096);
  const PTR_FLOATS = 16; // non-zero offset, like a real heap allocation
  const HEAPU8 = new Uint8Array(1 << 16);
  const LEVEL_PTR = 64;
  // Test hooks on the page: tick counts, and a way to fire what the real simulation would report.
  let onComplete = null;
  let onCheckpoint = null;
  let onDialogue = null;
  const stub = globalThis.__stub = {
    updates: 0,
    restored: [],
    switches: 0,
    input: null,
    loaded: [],
    completeLevel: (results) => onComplete && onComplete(results ?? { ticks: 0, respawns: 0, collected: 0, collectibles: 0 }),
    reachCheckpoint: (index) => onCheckpoint && onCheckpoint(index),
    triggerDialogue: (index) => onDialogue && onDialogue(index),
  };
  class Game {
    swapHeld = false;
    update() { stub.updates++; }
    handleInput(input) {
      stub.input = { ...input };
      // Like the simulation, a swap is the key's press edge: holding it switches once.
      if (input.swap && !this.swapHeld) { stub.switches++; scene.character = scene.character === 0 ? 1 : 0; }
      this.swapHeld = !!input.swap;
    }
    captureFrame() {
      if (scene.drainingAbility) scene.abilityCooldown = scene.abilityCooldown > 0.011 ? scene.abilityCooldown - 0.01 : 1;
      const out = HEAPF32.subarray(PTR_FLOATS);
      out.fill(0, 0, F.HEADER_SIZE);
      out[F.PLAYER_X] = scene.player.x; out[F.PLAYER_Y] = scene.player.y;
      out[F.PLAYER_W] = 1; out[F.PLAYER_H] = 1;
      out[F.CAMERA_X] = scene.camera.x; out[F.CAMERA_Y] = scene.camera.y;
      out[F.CHARACTER] = scene.character;
      out[F.ABILITY_STATE] = scene.abilityState; out[F.ABILITY_COOLDOWN] = scene.abilityCooldown;
      out[F.PARTICLE_COUNT] = 0;
      return F.HEADER_SIZE;
    }
    framePtr() { return PTR_FLOATS * 4; }
    setSoundCallback() {}
    levelBuffer(size) {
      if (LEVEL_PTR + size > HEAPU8.length) throw new Error('the stub has no room for a level of ' + size + ' bytes');
      return LEVEL_PTR;
    }
    loadLevel(address, size) {
      // The level hash (FNV-1a 64 of the blob), as Game.levelHash() gives it.
      let hash = 0xcbf29ce484222325n;
      for (const byte of HEAPU8.subarray(address, address + size)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
      stub.loaded.push(hash.toString(16).padStart(16, '0'));
      return true;
    }
    setLevelCompleteCallback(cb) { onComplete = cb; }
    setCheckpointCallback(cb) { onCheckpoint = cb; }
    setDialogueCallback(cb) { onDialogue = cb; }
    getResults() { return { ticks: 0, respawns: 0, collected: 0, collectibles: 0 }; }
    restoreCheckpoint(index) { stub.restored.push(index); return true; }
    delete() {}
  }
  export default async function createWasmModule() { return { Game, HEAPF32, HEAPU8 }; }
`;

/**
 * The level file every level id loads under the stub. Static geometry is uploaded with `loadLevel`, so this is
 * where the scene's platforms and goals come from. A scene without platforms gets the default list (an empty one
 * is a validator error).
 */
export const stubLevel = (scene: StubScene) => ({
  name: scene.levelName,
  ...(scene.levelDescription ? { description: scene.levelDescription } : {}),
  platforms: scene.platforms ?? DEFAULT_PLATFORMS,
  goals: scene.goals ?? [],
  ...(scene.spawn ? { spawn: scene.spawn } : {}),
  ...(scene.dialogue ? { dialogue: scene.dialogue } : {}),
});

/** What `__stub.loaded` holds for a level file with this content. */
export const hashOf = (level: unknown): string => levelHash(normalizeLevelData(level).coreLevel);

export type StubRoutes = {
  /** Served as `/levels/manifest.json` instead of the real one (every entry's file still gets `stubLevel`). */
  manifest?: unknown;
  /** Per level file (`b.json`): what differs from `stubLevel`, and a delay before the response (a slow connection). */
  levels?: Record<string, { name?: string; killY?: number; delayMs?: number }>;
};

/** Only the module: levels, manifest and the rest come from the dev server, as in a real run. */
export const routeWasmModule = async (page: Page, scene: StubScene) => {
  await page.route('**/src/wasm/main.js*', (route) =>
    route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: wasmStubSource(scene) }));
};

export const routeWasmStub = async (page: Page, scene: StubScene, routes: StubRoutes = {}) => {
  if (routes.manifest !== undefined) {
    await page.route('**/levels/manifest.json*', (route) =>
      route.fulfill({ contentType: 'application/json', body: JSON.stringify(routes.manifest) }));
  }
  await routeWasmModule(page, scene);
  await page.route(
    (url) => url.pathname.startsWith('/levels/') && url.pathname.endsWith('.json') && url.pathname !== '/levels/manifest.json',
    async (route) => {
      const override = routes.levels?.[new URL(route.request().url()).pathname.split('/').pop() ?? ''];
      if (override?.delayMs) await new Promise((resolve) => setTimeout(resolve, override.delayMs));
      const { delayMs: _delay, ...changes } = override ?? {};
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...stubLevel(scene), ...changes }) });
    },
  );
};
