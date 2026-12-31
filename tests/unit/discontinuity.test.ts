import { beforeAll, describe, expect, it } from 'vitest';
import type { GameModule } from '../../src/wasm/loader';
import { Bot, loadNodeWasm, readLevelFile, wasmBuilt } from './wasmHarness';

/** FrameLayout::DISCONTINUITY on the real module: what `interpolateFrame` must not blend across. */
describe.skipIf(!wasmBuilt)('the snapshot discontinuity counter (real WASM)', () => {
  let module: GameModule;
  beforeAll(async () => { module = await loadNodeWasm(); });

  const floor = { spawn: { x: 0, y: 0 }, platforms: [{ position: { x: 0, y: -1 }, size: { x: 4, y: 0.2 } }], goals: [{ position: { x: 100, y: 0 }, size: { x: 1, y: 1 } }] };

  it('changes on a level load and on a respawn, and holds through ordinary movement', () => {
    const bot = new Bot(module, floor);
    const loaded = bot.frame.discontinuity;
    expect(loaded).toBeGreaterThan(0);
    bot.hold({ right: true }, 10).jump(10);
    expect(bot.frame.discontinuity).toBe(loaded);
    // Off the end of the floor, down past the kill plane and back to the spawn.
    bot.until((b) => b.frame.mission.respawns > 0, { right: true });
    expect(bot.frame.discontinuity).toBe(loaded + 1);
    bot.dispose();
  });

  it('changes when control swaps to the other dog', () => {
    const bot = new Bot(module, readLevelFile('courier-4.json'));
    const loaded = bot.frame.discontinuity;
    expect(bot.frame.partners).toHaveLength(1);
    bot.hold({}, 2).swap(); // the first input after a load only syncs the held keys
    expect(bot.frame.discontinuity).toBe(loaded + 1);
    bot.dispose();
  });
});
