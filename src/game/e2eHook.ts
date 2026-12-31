import type { GpuInfo } from '../gl/context';
import type { InputSource } from './actions';
import { ReplayCursor, decodeReplay, type MissionCounts } from './replay';

/**
 * A test seam for the real-WASM browser lane (tests/e2e-real, `npm run test:e2e:real`). It exists only when the page
 * URL has `?e2e`; a player never sees it. The page then starts **frozen** (the simulation takes no ticks, the last
 * snapshot is still drawn, so a screenshot of tick 0 is deterministic) and `window.__bv` can feed a recorded replay
 * into the game loop's own input path, so the run is played by the real loop, module, snapshot and renderer.
 */

export const e2eRequested = (search: string): boolean => new URLSearchParams(search).has('e2e');

export type E2ePlayOutcome =
  | { completed: true; ticks: number; results: MissionCounts }
  | { completed: false; ticks: number; reason: string };

export type E2eDrawn = { camera: { x: number; y: number }; player: { x: number; y: number } };

export type E2eHook = {
  /** True once the module, the first level and the loop are up. */
  ready: boolean;
  /** Level ids from the manifest. */
  levels(): string[];
  /** Ticks the loop has run since the page opened (every `input.poll`). */
  ticks(): number;
  /** The granted context attributes, renderer string and MAX_TEXTURE_SIZE. */
  gpu(): GpuInfo;
  /** Where the last frame drew the camera and the driven dog (after interpolation). */
  drawn(): E2eDrawn;
  /** Load a level from its spawn (forgetting any checkpoint) and stay frozen. */
  load(levelId: string): Promise<boolean>;
  /** Stop or resume the simulation (drawing goes on). */
  freeze(on: boolean): void;
  /** Load `levelId`, then play a replay code through the loop (unfrozen) until the level completes or the keys end. */
  play(levelId: string, code: string): Promise<E2ePlayOutcome>;
};

declare global {
  interface Window { __bv?: E2eHook }
}

/** The state behind the hook; the runtime creates one when `?e2e` is asked for and wires it in at four points. */
export class E2eControl {
  frozen = true;
  tickCount = 0;
  drawn: E2eDrawn = { camera: { x: 0, y: 0 }, player: { x: 0, y: 0 } };
  private cursor: ReplayCursor | null = null;
  private finish: ((outcome: E2ePlayOutcome) => void) | null = null;

  /** Called after every draw. A copy: the loop reuses the frame's objects. */
  onDraw(frame: { camera: { x: number; y: number }; player: { position: { x: number; y: number } } }): void {
    this.drawn = { camera: { ...frame.camera }, player: { ...frame.player.position } };
  }

  /** The loop's input: the replay's keys while one is playing, else the real devices. */
  wrap(source: InputSource): InputSource {
    return {
      poll: () => {
        this.tickCount++;
        const cursor = this.cursor;
        if (!cursor) return source.poll();
        const bits = cursor.next();
        if (bits >= 0) return bits;
        // The keys ran out before the level completed.
        this.cursor = null;
        this.frozen = true;
        this.finish?.({ completed: false, ticks: cursor.position, reason: 'The replay ended before the level completed.' });
        return 0;
      },
      discard: () => source.discard(),
    };
  }

  /** The level-complete callback calls this first. */
  onComplete(results: MissionCounts): void {
    const cursor = this.cursor;
    this.cursor = null;
    this.frozen = true;
    this.finish?.({
      completed: true,
      ticks: cursor?.position ?? results.ticks,
      results: { ticks: results.ticks, respawns: results.respawns, collected: results.collected, collectibles: results.collectibles },
    });
  }

  /** Start feeding `code`; resolves when the run ends. The level must already be loaded and frozen. */
  start(code: string): Promise<E2ePlayOutcome> {
    const decoded = decodeReplay(code);
    if (!decoded.ok) return Promise.resolve({ completed: false, ticks: 0, reason: decoded.error });
    return new Promise((resolve) => {
      this.cursor = new ReplayCursor(decoded.replay.runs);
      this.finish = (outcome) => { this.finish = null; resolve(outcome); };
      this.frozen = false;
    });
  }
}
