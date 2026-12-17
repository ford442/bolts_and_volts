import { expect, test } from '@playwright/test';
import { canvasOf, levelIds, nextFrames, openGame } from './realWasm';

// Tick 0 of every shipped level, drawn by the real module and shader on SwiftShader: the simulation is frozen
// (`?e2e` starts frozen), so the frame depends on the level and the renderer alone. Baselines are in
// tests/e2e-real/__screenshots__; see playwright.real.config.ts for how to update them.

test('tick 0 of every level matches its baseline', async ({ page }) => {
  await openGame(page);
  for (const id of await levelIds(page)) {
    expect(await page.evaluate((levelId) => window.__bv!.load(levelId), id)).toBe(true);
    await nextFrames(page, 4);
    await expect(canvasOf(page)).toHaveScreenshot(`${id}.png`);
  }
});
