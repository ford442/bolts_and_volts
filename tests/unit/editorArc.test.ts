import { describe, expect, it } from 'vitest';
import { ARC_MAX_TICKS, arcStart, launcherArc } from '../../src/editor/arc';
import { openDraft } from '../../src/editor/document';
import type { LevelFile } from '../../src/lib/levelSchema';
import { loadNodeWasm, readLevelFile, wasmBuilt } from './wasmHarness';

/** The launcher arc runs the real simulation headless (skipped when the module is not built). */
describe.skipIf(!wasmBuilt)('launcher arc (real simulation)', () => {
  const withGame = async (run: (module: Awaited<ReturnType<typeof loadNodeWasm>>, game: InstanceType<Awaited<ReturnType<typeof loadNodeWasm>>['Game']>) => void) => {
    const module = await loadNodeWasm();
    const game = new module.Game();
    try { run(module, game); } finally { game.delete(); }
  };

  it('follows a straight-up pad to its peak and back down onto it', async () => {
    const draft: LevelFile = {
      spawn: { x: 0, y: 0.5 },
      platforms: [{ position: { x: 0, y: -0.2 }, size: { x: 20, y: 0.4 } }],
      launchers: [{ position: { x: 4, y: 0.2 }, size: { x: 1, y: 0.4 }, velocity: { x: 0, y: 12 } }],
    };
    await withGame((module, game) => {
      const points = launcherArc(module, game, draft, 0);
      expect(points[0]).toEqual(arcStart(draft.launchers![0]));
      const peak = Math.max(...points.map((p) => p.y));
      expect(peak).toBeGreaterThan(2);
      expect(points.every((p) => Math.abs(p.x - 4) < 1e-6)).toBe(true);
      // Lands back on the pad, which launches again: the path runs to the cap without a jump in position.
      expect(points.length).toBeGreaterThan(30);
      expect(points.length).toBeLessThanOrEqual(ARC_MAX_TICKS + 1);
    });
  });

  it('ends where an angled launch lands', async () => {
    const draft: LevelFile = {
      spawn: { x: 0, y: 0.5 },
      platforms: [{ position: { x: 0, y: -0.2 }, size: { x: 40, y: 0.4 } }],
      launchers: [{ position: { x: 0, y: 0.2 }, size: { x: 1, y: 0.4 }, velocity: { x: 6, y: 10 } }],
    };
    await withGame((module, game) => {
      const points = launcherArc(module, game, draft, 0);
      const end = points[points.length - 1];
      expect(end.x).toBeGreaterThan(3);
      expect(end.y).toBeCloseTo(0.4, 2); // standing on the floor
      expect(points.length).toBeLessThan(ARC_MAX_TICKS);
    });
  });

  it('stops at a respawn instead of drawing the jump back to the spawn', async () => {
    const draft: LevelFile = {
      spawn: { x: 0, y: 0.5 },
      platforms: [{ position: { x: 0, y: -0.2 }, size: { x: 4, y: 0.4 } }],
      launchers: [{ position: { x: 0, y: 0.2 }, size: { x: 1, y: 0.4 }, velocity: { x: 12, y: 4 } }],
      killY: -3,
    };
    await withGame((module, game) => {
      const points = launcherArc(module, game, draft, 0);
      expect(Math.min(...points.map((p) => p.y))).toBeLessThan(-3);
      for (let i = 1; i < points.length; i++) {
        expect(Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)).toBeLessThan(2);
      }
    });
  });

  it("previews courier-2's launch pad up to the drop-off deck", async () => {
    const { draft } = openDraft(readLevelFile('courier-2.json'));
    await withGame((module, game) => {
      const points = launcherArc(module, game, draft, 0);
      expect(Math.max(...points.map((p) => p.y))).toBeGreaterThan(4.9); // above the deck
      expect(launcherArc(module, game, draft, 9)).toEqual([]);
    });
  });
});
