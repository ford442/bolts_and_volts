import type { CoreLevel } from '../lib/levelData';
import type { GamePort, ModulePort } from './runtime/ports';
import { bitsToInput, ReplayCursor, type Replay } from './replay';
import { loadSimLevel } from './simLevel';
import { createFrameState, readFrame, viewFrame, type FrameState } from './snapshot';
import { FIXED_STEP } from './timing';

/**
 * A recorded run raced beside the live one: a second `Game` (its own simulation, no sounds, no callbacks) loaded with
 * the same level and fed the replay's keys, one tick for every tick of the live game. The loop reads it through
 * `tick()` and `capture()` and draws its dogs pale and translucent (`Scene.ghosts`). When the replay's keys run out it
 * stands where it finished (at the goal, for a replay of a completed run).
 */
export class Ghost {
  private readonly module: ModulePort;
  private readonly game: GamePort;
  private readonly frame: FrameState = createFrameState();
  private readonly keys = bitsToInput(0);
  private readonly before: FrameState = createFrameState();
  private hasBefore = false;
  private cursor: ReplayCursor | null = null;
  private running = false;

  constructor(module: ModulePort) {
    this.module = module;
    this.game = new module.Game();
  }

  /**
   * Line up at tick 0 of `level` with `replay`, which must have begun at the spawn (a ghost shares the live run's
   * clock, and a run resumed from a checkpoint has none). Returns false when it cannot race it.
   */
  start(level: CoreLevel, replay: Replay): boolean {
    if (replay.checkpoint !== null || !loadSimLevel(this.module, this.game, level)) {
      this.stop();
      return false;
    }
    this.cursor = new ReplayCursor(replay.runs);
    this.hasBefore = false;
    this.running = true;
    return true;
  }

  /** Nothing to draw until the next `start`. */
  stop(): void {
    this.running = false;
    this.cursor = null;
  }

  get active(): boolean { return this.running; }

  /** Play the replay's next tick (the live game just played one). A no-op once the replay has ended. */
  tick(): void {
    if (!this.running || !this.cursor) return;
    const bits = this.cursor.next();
    // Ended: it stands still, so there is nothing to interpolate from.
    this.hasBefore = bits >= 0;
    if (bits < 0) return;
    this.read(this.before);
    this.game.handleInput(bitsToInput(bits, this.keys));
    this.game.update(FIXED_STEP);
  }

  /** The ghost's own snapshot for this frame, or null when it is not racing. Reused: read it before the next call. */
  capture(): FrameState | null {
    if (!this.running) return null;
    this.read(this.frame);
    return this.frame;
  }

  /** Its state from before the last tick, or null when there is none to interpolate from. */
  previous(): FrameState | null {
    return this.running && this.hasBefore ? this.before : null;
  }

  private read(out: FrameState): void {
    const length = this.game.captureFrame();
    // Re-read HEAPF32 every call: memory growth replaces it and detaches the old buffer.
    readFrame(viewFrame(this.module.HEAPF32, this.game.framePtr(), length), out);
  }

  dispose(): void {
    this.running = false;
    this.game.delete();
  }
}
