import { expect, test, type Page } from '@playwright/test';
import { encodeReplay, legacyLevelHash } from '../../src/game/replay';
import { REPLAYS_KEY } from '../../src/game/replayStore';
import { normalizeLevelData } from '../../src/lib/levelData';
import { hashOf, routeWasmStub, stubLevel, type StubScene } from './wasmStub';

// The stubbed module reports whatever the test says the run took; what is under test here is the shell: recording
// per-tick input, keeping the best run, showing it, offering its code and starting the ghost.
const SCENE: StubScene = { levelName: 'Replay Level', spawn: { x: 0, y: 1 } };
const open = async (page: Page) => {
  await routeWasmStub(page, SCENE);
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
  expect(best.code.startsWith('bv2.')).toBe(true);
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
  await expect(page.getByTestId('replay-export')).toHaveValue(/^bv2\./);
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

test('a best run saved as a bv1. code is rewritten when its level loads, and races as the ghost', async ({ page }) => {
  await open(page);
  const levelId = await page.locator('.game-controls select').inputValue();
  const level = stubLevel(SCENE);
  // bv1. was the same bytes with the older level hash in them.
  const run = { simVersion: 1, levelId, checkpoint: null, runs: [{ bits: 2, length: 40 }] };
  const old = encodeReplay({ ...run, levelHash: legacyLevelHash(normalizeLevelData(level).coreLevel) }).replace('bv2.', 'bv1.');
  await page.evaluate(([key, store]) => window.localStorage.setItem(key, store),
    [REPLAYS_KEY, JSON.stringify({ best: { [levelId]: { code: old, ticks: 39 } }, imported: {}, ghost: 'best' })] as const);
  await page.reload();
  await expect(page.getByText('Replay Level')).toBeVisible();
  await expect.poll(async () => (await stored(page)).best[levelId]).toEqual({ code: encodeReplay({ ...run, levelHash: hashOf(level) }), ticks: 39 });
  await expect.poll(() => loadedCount(page)).toBe(2);  // the level, and the ghost's copy of it
});

test('importing something that is not a replay says so and keeps what was stored', async ({ page }) => {
  await open(page);
  await page.getByTestId('open-settings').click();
  await page.getByTestId('tab-replays').click();
  await page.getByTestId('replay-import').fill('bv2.definitely-not-a-replay');
  await page.getByTestId('replay-import-button').click();
  await expect(page.getByTestId('replay-message')).not.toHaveText('');
  expect(await stored(page)).toBeNull();
});
