import { bitsToInput } from '../game/replay';
import { loadSimLevel } from '../game/simLevel';
import { AnimState, createFrameState, readFrame, viewFrame } from '../game/snapshot';
import { FIXED_STEP } from '../game/timing';
import { normalizeLevelData } from '../lib/levelData';
import type { LevelFile, Vec2 } from '../lib/levelSchema';
import type { GamePort, ModulePort } from '../game/runtime/ports';
import { DOG_SIZE } from './kinds';

/**
 * Where a launcher really sends the dog: the draft run headless in a `Game` of the editor's own (the real simulation,
 * so platforms, other launchers and the kill plane all count), with the dog standing in the launcher and no keys held.
 * The path ends when the dog lands, respawns (a jump in position) or after `maxTicks`.
 */

/** About five seconds: longer than any launch worth previewing. */
export const ARC_MAX_TICKS = 300;
/** A move longer than this in one tick is a respawn, not flight. */
const TELEPORT = 2;

/** The dog's starting centre: on the launcher's bottom edge, as if it walked onto a pad on the floor. */
export const arcStart = (launcher: { position: Vec2; size: Vec2 }): Vec2 => ({
  x: launcher.position.x,
  y: launcher.position.y - launcher.size.y / 2 + DOG_SIZE.y / 2,
});

export const launcherArc = (module: ModulePort, game: GamePort, draft: LevelFile, launcherIndex: number, maxTicks = ARC_MAX_TICKS): Vec2[] => {
  const launcher = draft.launchers?.[launcherIndex];
  if (!launcher) return [];
  const start = arcStart(launcher);
  // One dog (Bolts), no payload to fetch: only the flight matters.
  const { partner: _partner, payload: _payload, ...rest } = draft;
  if (!loadSimLevel(module, game, normalizeLevelData({ ...rest, spawn: start }).coreLevel)) return [];
  const frame = createFrameState();
  const keys = bitsToInput(0);
  const points: Vec2[] = [start];
  let last = start;
  for (let tick = 0; tick < maxTicks; tick++) {
    game.handleInput(keys);
    game.update(FIXED_STEP);
    // Capture first: the snapshot's address can change when it is rebuilt.
    const length = game.captureFrame();
    readFrame(viewFrame(module.HEAPF32, game.framePtr(), length), frame);
    const p = frame.player.position;
    if (Math.hypot(p.x - last.x, p.y - last.y) > TELEPORT) break;
    last = { x: p.x, y: p.y };
    points.push(last);
    const grounded = frame.anim.state === AnimState.Idle || frame.anim.state === AnimState.Run;
    if (tick > 2 && grounded) break;
  }
  return points;
};
