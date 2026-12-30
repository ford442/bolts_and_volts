import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CatState } from '../../src/game/snapshot';
import type { GameModule } from '../../src/wasm/loader';
import { Bot, loadNodeWasm, readLevelFile, wasmBuilt } from './wasmHarness';

/**
 * Scripted solutions for the courier levels that introduce the new verbs, replayed against the real WASM simulation,
 * plus runs showing that each verb is needed: without it the same route stalls or kills. Skipped when the module is
 * not built (`npm run build:wasm:verifier`); CI builds it before the unit tests.
 */

const CRACKED_FLOOR = 1; // courier-3 platform index

let module: GameModule;
const bots: Bot[] = [];
const play = (level: unknown): Bot => {
  const bot = new Bot(module, level);
  bots.push(bot);
  return bot;
};
const level = (file: string) => readLevelFile(file) as Record<string, unknown>;

describe.skipIf(!wasmBuilt)('level solutions (real WASM)', () => {
  beforeAll(async () => {
    module = await loadNodeWasm();
  });
  afterEach(() => {
    while (bots.length) bots.pop()?.dispose();
  });

  describe('courier-3: breakables, crate, plate and door, tunnel cat', () => {
    /** Upper room: collectible, then pound through the cracked floor beside the crate. */
    const breakIn = (bot: Bot) => bot.walkTo(3).jump(30).hold({}, 30).walkTo(6.5).jump(12).ability().hold({}, 60);
    /** From the lower room, over the fallen crate to the tunnel doorway (the cat's pounce stops short of it). */
    const toDoorway = (bot: Bot) => bot.walkTo(6.6).jump(8, { right: true }).walkTo(10.4).walkTo(11.8);
    /** Bait the pounce from the doorway, then pound while the cat shakes it off. */
    const stunCat = (bot: Bot) => bot.until((b) => b.frame.cats[0].state === CatState.Recover).hold({}, 10).jump(6).ability().hold({}, 10);

    it('is finished, with every collectible and no respawn', () => {
      const bot = play(level('courier-3.json'));
      breakIn(bot);
      expect(bot.frame.broken).toEqual([CRACKED_FLOOR]);
      expect(bot.frame.crates[0].flag).toBe(false); // fell, whole
      expect(bot.frame.plates[0].flag).toBe(true); // ... onto the plate
      expect(bot.frame.doors[0].flag).toBe(true);
      bot.walkTo(-1.4); // lower-room collectible (and the checkpoint)
      toDoorway(bot);
      stunCat(bot);
      expect(bot.frame.cats[0].state).toBe(CatState.Stunned);
      bot.walkTo(17.5).hold({ right: true }, 120);
      expect(bot.report.completed).toBe(true);
      expect(bot.report.results).toEqual({ ticks: expect.any(Number), respawns: 0, collected: 3, collectibles: 3 });
      expect(bot.report.dialogue).toEqual([0, 1, 2]);
      expect(bot.report.checkpoints[0]).toBe(0);
      expect(bot.report.sounds).toContain('ground_pound');
      // The world verbs sound too (names in public/audio/sfx.json).
      expect(bot.report.sounds).toEqual(expect.arrayContaining(['plate', 'door_open', 'cat_stun']));
      expect(bot.report.sounds.filter((s) => s === 'collect')).toHaveLength(3);
    });

    it('the cracked floor holds under a plain landing and under Volts', () => {
      const bot = play(level('courier-3.json'));
      bot.walkTo(6.5).jump(30).hold({}, 30);
      expect(bot.frame.broken).toEqual([]);
      bot.swap().jump(12).ability().hold({}, 90); // Volts's ability is a hover
      expect(bot.frame.character).toBe(1);
      expect(bot.frame.broken).toEqual([]);
      expect(bot.feet).toBeGreaterThan(-0.1);
    });

    it('without the crate the door shuts behind Bolts as he leaves the plate', () => {
      const bot = play({ ...level('courier-3.json'), crates: [] });
      breakIn(bot).walkTo(7.5);
      expect(bot.frame.doors[0].flag).toBe(true); // Bolts on the plate
      bot.until((b) => b.x >= 10.5 || b.ticks > 60 * 30, { right: true });
      expect(bot.frame.doors[0].flag).toBe(false);
      expect(bot.x).toBeLessThan(10.8 - 0.25 + 0.01);
    });

    it('the tunnel cat is not passed without a pound', () => {
      const bot = play(level('courier-3.json'));
      breakIn(bot);
      toDoorway(bot);
      bot.until((b) => b.frame.cats[0].state === CatState.Recover);
      bot.hold({ right: true }, 60 * 10);
      expect(bot.report.completed).toBe(false);
      expect(bot.frame.mission.respawns).toBeGreaterThan(0);
    });
  });

  describe('courier-4: tag team, terminal by id', () => {
    /** Bolts onto the plate (door open), then drive Volts: high collectible, hover over the pit, poke the terminal. */
    const voltsRun = (bot: Bot, hover = true) => {
      bot.hold({}, 10).walkTo(2).swap().walkTo(4.5).jump(30).hold({}, 20).walkTo(7.5);
      bot.until((b) => b.x >= 7.95, { right: true });
      for (let i = 0; i < 20; i++) bot.step({ right: true, jump: true, ability: hover && i === 6 });
      bot.until((b) => b.x >= 13 || b.y < -3.5, { right: true }, 300).hold({}, 40);
      return bot;
    };

    it('is finished by both dogs together, with every collectible and no respawn', () => {
      const bot = play(level('courier-4.json'));
      voltsRun(bot);
      expect(bot.frame.character).toBe(1);
      expect(bot.frame.partners[0].character).toBe(0); // Bolts waits on the plate
      bot.walkTo(13.8).ability().jump(30).hold({}, 30);
      expect(bot.frame.terminals[0].flag).toBe(true);
      bot.swap().hold({}, 30);
      expect(bot.frame.character).toBe(0);
      expect(bot.frame.plates[0].flag).toBe(true); // Bolts stayed put on it
      bot.walkTo(7.7);
      expect(bot.frame.plates[0].flag).toBe(false);
      expect(bot.frame.doors[0].flag).toBe(true); // the plate is up, but the terminal holds the door open
      bot.until((b) => b.y < -3.5, { right: true }, 300).hold({}, 20).walkTo(9.5).walkTo(14.6);
      bot.until((b) => b.x >= 15.1, { right: true }).jump(20, { right: true }).walkTo(18.8);
      bot.until((b) => b.frame.cats[0].state === CatState.Recover).hold({}, 10).jump(6).ability().hold({}, 10);
      expect(bot.frame.cats[0].state).toBe(CatState.Stunned);
      bot.walkTo(25.5);
      expect(bot.report.completed).toBe(true);
      expect(bot.report.results).toEqual({ ticks: expect.any(Number), respawns: 0, collected: 3, collectibles: 3 });
      expect(bot.report.dialogue).toEqual([0, 1, 2, 3]);
      expect(bot.report.sounds.filter((s) => s === 'switch')).toHaveLength(2);
    });

    it('the plate holds the door only while Bolts is on it', () => {
      const bot = play(level('courier-4.json'));
      bot.hold({}, 10).walkTo(2);
      expect(bot.frame.doors[0].flag).toBe(true);
      bot.until((b) => b.x >= 5.7 || b.ticks > 60 * 10, { right: true });
      expect(bot.frame.doors[0].flag).toBe(false);
      bot.hold({ right: true }, 60);
      expect(bot.x).toBeLessThan(6.0 - 0.25 + 0.01); // stopped by the shut door
    });

    it('Volts cannot press the plate', () => {
      const bot = play(level('courier-4.json'));
      bot.hold({}, 10).swap().walkTo(2);
      expect(bot.frame.character).toBe(1);
      expect(bot.frame.plates[0].flag).toBe(false);
      expect(bot.frame.doors[0].flag).toBe(false);
    });

    it('the terminal ledge is out of reach without the hover', () => {
      const bot = play(level('courier-4.json'));
      voltsRun(bot, false);
      expect(bot.y).toBeLessThan(-3);
      bot.walkTo(13.8).ability();
      expect(bot.frame.terminals[0].flag).toBe(false);
    });
  });
});
