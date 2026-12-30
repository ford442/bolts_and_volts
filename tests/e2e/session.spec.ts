import { expect, test, type Page } from '@playwright/test';
import { LEGACY_PROGRESS_KEY_V1, PROGRESS_KEY } from '../../src/game/session';
import { routeWasmStub } from './wasmStub';

// a -> b ends the route; c names a level that is not in the manifest.
const MANIFEST = {
  levels: [
    { id: 'a', file: 'a.json', name: 'Alpha', next: 'b' },
    { id: 'b', file: 'b.json', name: 'Beta' },
    { id: 'c', file: 'c.json', name: 'Gamma', next: 'ghost' },
  ],
};

const onLevel = (page: Page, id: string) => expect(page.getByText(`level: ${id} (${id})`)).toBeVisible();

/** Boots on the manifest's first level; by then the stub module is loaded and the level-select handler is wired. */
const open = async (page: Page) => {
  await routeWasmStub(page, { levelName: 'Session Level' }, { manifest: MANIFEST });
  await page.goto('/');
  await onLevel(page, 'a');
  await expect(page.getByTestId('reset-progress')).toHaveText('Reset progress (0/3)');
};
const updates = (page: Page) => page.evaluate(() => window.__stub.updates);

test('the complete screen offers Next only when the manifest entry names a level, and never wraps', async ({ page }) => {
  await open(page);
  await onLevel(page, 'a');

  await page.evaluate(() => window.__stub.completeLevel());
  await expect(page.getByTestId('level-complete')).toBeVisible();
  await expect(page.getByTestId('complete-next')).toBeVisible();
  await expect(page.getByTestId('route-end')).toHaveCount(0);

  await page.getByTestId('complete-next').click();
  await onLevel(page, 'b');
  await expect(page.getByTestId('level-complete')).toHaveCount(0);

  // b has no `next`: the route ends, rather than wrapping to a.
  await page.evaluate(() => window.__stub.completeLevel());
  await expect(page.getByTestId('level-complete')).toBeVisible();
  await expect(page.getByTestId('complete-next')).toHaveCount(0);
  await expect(page.getByTestId('route-end')).toBeVisible();
  await expect(page.getByTestId('complete-reload')).toBeVisible();
});

test('a next that names no manifest entry ends the route too', async ({ page }) => {
  const warnings: string[] = [];
  page.on('console', (message) => { if (message.type() === 'warning') warnings.push(message.text()); });
  await open(page);
  await page.getByRole('combobox').selectOption('c');
  await onLevel(page, 'c');

  await page.evaluate(() => window.__stub.completeLevel());
  await expect(page.getByTestId('route-end')).toBeVisible();
  await expect(page.getByTestId('complete-next')).toHaveCount(0);
  expect(warnings.join('\n')).toContain('"ghost"');
});

test('Escape pauses the simulation and resumes it; the complete screen pauses until a level loads', async ({ page }) => {
  await open(page);
  await expect.poll(() => updates(page)).toBeGreaterThan(3);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-overlay')).toBeVisible();
  const frozen = await updates(page);
  await page.waitForTimeout(250);
  expect(await updates(page)).toBe(frozen);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pause-overlay')).toHaveCount(0);
  await expect.poll(() => updates(page)).toBeGreaterThan(frozen);

  // Level complete pauses; Escape does not lift it.
  await page.evaluate(() => window.__stub.completeLevel());
  await expect(page.getByTestId('level-complete')).toBeVisible();
  const stopped = await updates(page);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  await expect(page.getByTestId('level-complete')).toBeVisible();
  await expect(page.getByTestId('pause-overlay')).toHaveCount(0);
  expect(await updates(page)).toBe(stopped);

  // Next clears it.
  await page.getByTestId('complete-next').click();
  await onLevel(page, 'b');
  await expect.poll(() => updates(page)).toBeGreaterThan(stopped);
});

test('finished levels and the active checkpoint survive a reload; Reset progress clears them', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.__stub.completeLevel());
  await page.getByTestId('complete-next').click();
  await onLevel(page, 'b');
  await expect(page.getByTestId('reset-progress')).toHaveText('Reset progress (1/3)');

  await page.evaluate(() => window.__stub.reachCheckpoint(2));
  await page.reload();
  await expect(page.getByTestId('reset-progress')).toHaveText('Reset progress (1/3)');
  await onLevel(page, 'b');  // first level not finished
  expect(await page.evaluate(() => window.__stub.restored)).toEqual([2]);  // and the checkpoint is put back on

  await page.getByTestId('reset-progress').click();
  await onLevel(page, 'a');
  await expect(page.getByTestId('reset-progress')).toHaveText('Reset progress (0/3)');
  expect(await page.evaluate((key) => window.localStorage.getItem(key), PROGRESS_KEY)).toBeNull();
  await page.reload();
  await onLevel(page, 'a');
  expect(await page.evaluate(() => window.__stub.restored)).toEqual([]);
});

test('the complete screen shows the run, and marks what beat the best kept with progress', async ({ page }) => {
  await open(page);
  const run = { ticks: 60 * 75 + 30, respawns: 2, collected: 1, collectibles: 3 };
  await page.evaluate((results) => window.__stub.completeLevel(results), run);
  await expect(page.getByTestId('result-time')).toContainText('1:15.50');
  await expect(page.getByTestId('result-respawns')).toContainText('2');
  await expect(page.getByTestId('result-collected')).toContainText('1 / 3');
  await expect(page.getByTestId('mission-results')).not.toContainText('best');

  await page.getByTestId('complete-reload').click();
  await expect(page.getByTestId('level-complete')).toHaveCount(0);
  await page.evaluate((results) => window.__stub.completeLevel(results), { ...run, ticks: 600, respawns: 3 });
  await expect(page.getByTestId('result-time')).toContainText('new best!');
  await expect(page.getByTestId('result-respawns')).toContainText('best 2');
  await expect(page.getByTestId('result-collected')).toContainText('best 1 / 3');
  const saved = await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? '{}'), PROGRESS_KEY);
  expect(saved.bests.a).toEqual({ ticks: 600, respawns: 2, collected: 1, collectibles: 3 });

  // A level with no collectibles shows no collectibles row.
  await page.getByTestId('complete-reload').click();
  await expect(page.getByTestId('level-complete')).toHaveCount(0);  // the reload has finished
  await page.evaluate(() => window.__stub.completeLevel({ ticks: 60, respawns: 0, collected: 0, collectibles: 0 }));
  await expect(page.getByTestId('result-time')).toBeVisible();
  await expect(page.getByTestId('result-collected')).toHaveCount(0);
});

test('v1 progress is migrated to the v2 key on boot', async ({ page }) => {
  await routeWasmStub(page, { levelName: 'Session Level' }, { manifest: MANIFEST });
  await page.addInitScript((key) => {
    if (!window.sessionStorage.getItem('seeded')) {
      window.sessionStorage.setItem('seeded', '1');
      window.localStorage.setItem(key, JSON.stringify({ completed: ['a'], checkpoints: { b: 1 } }));
    }
  }, LEGACY_PROGRESS_KEY_V1);
  await page.goto('/');
  await onLevel(page, 'b');
  await expect(page.getByTestId('reset-progress')).toHaveText('Reset progress (1/3)');
  expect(await page.evaluate(() => window.__stub.restored)).toEqual([1]);
  const stored = await page.evaluate(([v1, v2]) => [window.localStorage.getItem(v1), window.localStorage.getItem(v2)], [LEGACY_PROGRESS_KEY_V1, PROGRESS_KEY]);
  expect(stored[0]).toBeNull();
  expect(JSON.parse(stored[1] ?? '{}')).toEqual({ completed: ['a'], checkpoints: { b: 1 }, bests: {} });
});

test('a dialogue box shows its line until its timer runs out, and a level load clears it', async ({ page }) => {
  await routeWasmStub(page, {
    levelName: 'Talky',
    dialogue: [{ position: { x: 0, y: 0 }, size: { x: 1, y: 1 }, text: 'Pound it. Gently.', speaker: 'Volts' }],
  }, { manifest: MANIFEST });
  await page.clock.install();
  await page.goto('/');
  await onLevel(page, 'a');
  await page.evaluate(() => window.__stub.triggerDialogue(0));
  await expect(page.getByTestId('dialogue')).toHaveText('Volts: Pound it. Gently.');
  await page.clock.runFor(2000);
  await expect(page.getByTestId('dialogue')).toBeVisible();
  await page.clock.runFor(2000);
  await expect(page.getByTestId('dialogue')).toHaveCount(0);

  await page.evaluate(() => window.__stub.triggerDialogue(5)); // no such box: nothing shown
  await expect(page.getByTestId('dialogue')).toHaveCount(0);
  await page.evaluate(() => window.__stub.triggerDialogue(0));
  await expect(page.getByTestId('dialogue')).toBeVisible();
  await page.getByRole('combobox').selectOption('b');
  await onLevel(page, 'b');
  await expect(page.getByTestId('dialogue')).toHaveCount(0);
});
