import type { Vec2 } from '../wasm/loader';
import type { FrameState } from './snapshot';
import { FIXED_STEP } from './timing';

/**
 * Render interpolation: the sim ticks at 60 Hz, so a faster display would repeat frames unevenly. The loop keeps the
 * snapshot from before the last tick beside the newest one and draws `alpha` of the way between them, which trails the
 * simulation by up to one tick. Nothing here feeds back into the sim.
 */

/** How far into the next tick the accumulator is, in [0, 1]. */
export const interpolationAlpha = (accumulator: number): number => Math.min(1, Math.max(0, accumulator / FIXED_STEP));

const lerp = (from: Vec2, to: Vec2, alpha: number): void => {
  to.x = from.x + (to.x - from.x) * alpha;
  to.y = from.y + (to.y - from.y) * alpha;
};

const lerpByIndex = (from: readonly { position: Vec2 }[], to: readonly { position: Vec2 }[], alpha: number): void => {
  const count = Math.min(from.length, to.length);
  for (let i = 0; i < count; i++) lerp(from[i].position, to[i].position, alpha);
};

/**
 * Move everything that moves in `current` back toward `previous`, in place (`current` is refilled from the sim before
 * the next call). Nothing is moved when the two differ in `discontinuity`: something teleported between them (a level
 * load, a respawn, a restored checkpoint, a change of which dog is driven) and must not be smeared across.
 * Particles stay where they are.
 */
export const interpolateFrame = (previous: FrameState, current: FrameState, alpha: number): void => {
  if (previous.discontinuity !== current.discontinuity) return;
  lerp(previous.camera, current.camera, alpha);
  lerp(previous.player.position, current.player.position, alpha);
  lerpByIndex(previous.partners, current.partners, alpha);
  lerpByIndex(previous.cats, current.cats, alpha);
  lerpByIndex(previous.hazards, current.hazards, alpha);
  lerpByIndex(previous.crates, current.crates, alpha);
  lerpByIndex(previous.payloads, current.payloads, alpha);
  lerpByIndex(previous.movers, current.movers, alpha);
};

/** Frame intervals shorter than this are a display faster than 60 Hz (the threshold is 70 Hz). */
const FAST_INTERVAL = 1 / 70;
/** Longer intervals are hitches or a hidden tab, not the display's rate. */
const MAX_INTERVAL = 0.05;
const WINDOW = 30;
const MIN_SAMPLES = 10;

/**
 * Whether the display refreshes faster than the sim ticks, from a majority of recent frame intervals. At 60 Hz there is
 * nothing to smooth, so `auto` leaves the newest state on screen and adds no latency.
 */
export class RefreshDetector {
  private readonly fast: boolean[] = [];
  private next = 0;
  private fastCount = 0;

  sample(seconds: number): void {
    if (!(seconds > 0) || seconds > MAX_INTERVAL) return;
    const isFast = seconds < FAST_INTERVAL;
    if (this.fast[this.next]) this.fastCount--;
    this.fast[this.next] = isFast;
    if (isFast) this.fastCount++;
    this.next = (this.next + 1) % WINDOW;
  }

  isHighRefresh(): boolean {
    return this.fast.length >= MIN_SAMPLES && this.fastCount * 2 > this.fast.length;
  }
}
