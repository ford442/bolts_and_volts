import { expect, test, type Page } from '@playwright/test';
import { REPLAYS_KEY } from '../../src/game/replayStore';
import { routeWasmStub } from './wasmStub';

// The stubbed module reports whatever the test says the run took; what is under test here is the shell: recording
// per-tick input, keeping the best run, showing it, offering its code and starting the ghost.
const open = async (page: Page) => {
  await routeWasmStub(page, { levelName: 'Replay Level', spawn: { x: 0, y: 1 } });
  await page.goto('/');
  await expect(page.getByText('Replay Level')).toBeVisible();
};

const updates = (page: Page) => page.evaluate(() => window.__stub.updates);
const loadedCount = (page: Page) => page.evaluate(() => window.__stub.loaded.length);
const stored = (page: Page) => page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? 'null'), REPLAYS_KEY);

test('a finished run is kept as the best, shown on the complete screen, and offered as a code', async ({ page }) => {
  await open(page);
  const before = await updates(page);
  await expect.poll(() => updates(page)).toBeGreaterThan(before + 30);  // some ticks to record
  await page.evaluate(() => window.__stub.completeLevel({ ticks: 40, respawns: 0, collected: 0, collectibles: 0 }));

  await expect(page.getByTestId('level-complete')).toBeVisible();
  await expect(page.getByTestId('replay-new-best')).toBeVisible();
  await expect(page.getByTestId('copy-replay')).toBeVisible();

  const store = await stored(page);
  const best = Object.values(store.best)[0] as { code: string; ticks: number };
  expect(best.code.startsWith('bv1.')).toBe(true);
  expect(best.ticks).toBe(40);
});

test('the best run is listed in the settings with its code, and Reset progress forgets it', async ({ page }) => {
  await open(page);
  await expect.poll(() => updates(page)).toBeGreaterThan(30);
  await page.evaluate(() => window.__stub.completeLevel({ ticks: 40, respawns: 0, collected: 0, collectibles: 0 }));
  await expect(page.getByTestId('level-complete')).toBeVisible();
  await page.getByTestId('complete-reload').click();

  await page.getByTestId('open-settings').click();
  await page.getByTestId('tab-replays').click();
  await expect(page.getByTestId('best-runs')).toContainText('0:00.67');  // 40 ticks at 60 per second
  await page.getByRole('button', { name: 'Copy code' }).click();
  await expect(page.getByTestId('replay-export')).toHaveValue(/^bv1\./);
  await page.getByTestId('settings-close').click();

  await page.getByTestId('reset-progress').click();
  await expect.poll(() => stored(page)).toBeNull();
});

test('a saved best run starts a ghost on the next load, a second Game beside the first', async ({ page }) => {
  await open(page);
  await expect.poll(() => updates(page)).toBeGreaterThan(30);
  await page.evaluate(() => window.__stub.completeLevel({ ticks: 40, respawns: 0, collected: 0, collectibles: 0 }));
  await expect(page.getByTestId('level-complete')).toBeVisible();
  const loadsBefore = await loadedCount(page);
  await page.getByTestId('complete-reload').click();
  await expect.poll(() => loadedCount(page)).toBeGreaterThanOrEqual(loadsBefore + 2);  // the level, and the ghost's copy of it
});

test('importing something that is not a replay says so and keeps what was stored', async ({ page }) => {
  await open(page);
  await page.getByTestId('open-settings').click();
  await page.getByTestId('tab-replays').click();
  await page.getByTestId('replay-import').fill('bv1.definitely-not-a-replay');
  await page.getByTestId('replay-import-button').click();
  await expect(page.getByTestId('replay-message')).not.toHaveText('');
  expect(await stored(page)).toBeNull();
});
