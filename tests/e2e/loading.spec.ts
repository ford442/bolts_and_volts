import { expect, test, type Page } from '@playwright/test';
import { hashOf, routeWasmStub, stubLevel, wasmStubSource } from './wasmStub';

const MANIFEST = {
  levels: [
    { id: 'a', file: 'a.json', name: 'Alpha' },
    { id: 'b', file: 'b.json', name: 'Beta' },
    { id: 'c', file: 'c.json', name: 'Gamma' },
  ],
};

const onLevel = (page: Page, id: string) => expect(page.getByText(`level: ${id} (${id})`)).toBeVisible();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test.describe('audio and start-up', () => {
  test('a sound that cannot be fetched does not stop start-up, and is named on screen', async ({ page }) => {
    await page.route('**/jump.mp3', (route) => route.fulfill({ status: 404, body: 'nope' }));
    await routeWasmStub(page, { levelName: 'Quiet Level' }, { manifest: MANIFEST });
    await page.goto('/');
    await onLevel(page, 'a');
    await expect(page.getByTestId('boot-overlay')).toHaveCount(0);
    await expect(page.getByTestId('audio-status')).toHaveText('Sounds unavailable: jump');
    await page.keyboard.press('Space');  // playing on, with that one sound silent, is fine
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('audio-status')).toBeVisible();
  });

  test('a network error on every sound still starts the game', async ({ page }) => {
    await page.route(/\/(jump|land|ground_pound|hover|switch)\.mp3/, (route) => route.abort());
    await routeWasmStub(page, { levelName: 'Silent Level' }, { manifest: MANIFEST });
    await page.goto('/');
    await onLevel(page, 'a');
    await expect(page.getByTestId('audio-status')).toContainText('Sounds unavailable: ');
    await expect(page.getByTestId('audio-status')).toContainText('land');
  });

  test('slow sounds do not delay the first frame: the game starts first, "Loading sounds…" is shown meanwhile', async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/land.mp3', async (route) => { await gate; await route.continue(); });
    await routeWasmStub(page, { levelName: 'Slow Audio Level' }, { manifest: MANIFEST });
    await page.goto('/');
    await onLevel(page, 'a');
    await expect(page.getByTestId('boot-overlay')).toHaveCount(0);
    await expect(page.getByTestId('audio-status')).toHaveText('Loading sounds…');
    await expect.poll(() => page.evaluate(() => window.__stub.updates)).toBeGreaterThan(5);  // the loop is running

    release();
    await expect(page.getByTestId('audio-status')).toHaveCount(0);  // all arrived: nothing to report
  });

  test('shows "Loading…" until the module and first level are ready', async ({ page }) => {
    await routeWasmStub(page, { levelName: 'Late Level' }, { manifest: MANIFEST });
    await page.route('**/src/wasm/main.js*', async (route) => {
      await sleep(1200);
      await route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: wasmStubSource({ levelName: 'Late Level' }) });
    });
    await page.goto('/');
    await expect(page.getByTestId('boot-overlay')).toHaveText('Loading…');
    await onLevel(page, 'a');
    await expect(page.getByTestId('boot-overlay')).toHaveCount(0);
  });

  test('a module that fails to start is reported on screen with a way to retry, not only in the console', async ({ page }) => {
    await routeWasmStub(page, { levelName: 'Broken' }, { manifest: MANIFEST });
    await page.route('**/src/wasm/main.js*', (route) => route.fulfill({
      contentType: 'application/javascript; charset=utf-8',
      body: 'export default async function createWasmModule() { throw new Error("wasm exploded"); }',
    }));
    const errors: string[] = [];
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto('/');
    const overlay = page.getByTestId('boot-overlay');
    await expect(overlay).toBeVisible();
    await expect(overlay).toHaveAttribute('role', 'alert');
    await expect(overlay).toContainText('The game could not start');
    await expect(overlay).toContainText('wasm exploded');
    await expect(page.getByTestId('boot-retry')).toBeVisible();
    expect(errors.join('\n')).toContain('Failed to initialize game');
  });
});

test.describe('overlapping level loads', () => {
  const hashWithKillY = (killY: number) => hashOf({ ...stubLevel({ levelName: 'unused' }), killY });

  test('a slow earlier switch cannot overwrite the level picked after it', async ({ page }) => {
    await routeWasmStub(page, { levelName: 'unused' }, {
      manifest: MANIFEST,
      levels: { 'a.json': { name: 'Alpha', killY: -11 }, 'b.json': { name: 'Beta (slow)', killY: -12, delayMs: 1500 }, 'c.json': { name: 'Gamma', killY: -13 } },
    });
    await page.goto('/');
    await onLevel(page, 'a');
    await expect(page.getByText('Alpha', { exact: true })).toBeVisible();

    const slow = page.waitForResponse((response) => response.url().includes('/b.json'));
    const select = page.getByRole('combobox');
    await select.selectOption('b');   // slow
    await select.selectOption('c');   // fast, and the one that counts
    await onLevel(page, 'c');
    await expect(page.getByText('Gamma', { exact: true })).toBeVisible();

    await slow;                       // the slow one has now answered...
    await page.waitForTimeout(300);   // ...and had every chance to apply itself
    await onLevel(page, 'c');
    await expect(page.getByText('Gamma', { exact: true })).toBeVisible();
    await expect(page.getByText('Beta (slow)')).toHaveCount(0);
    // The simulation was never given the superseded level.
    expect(await page.evaluate(() => window.__stub.loaded)).toEqual([hashWithKillY(-11), hashWithKillY(-13)]);
  });

  test('switching back and forth quickly ends on the last one picked', async ({ page }) => {
    await routeWasmStub(page, { levelName: 'unused' }, {
      manifest: MANIFEST,
      levels: { 'a.json': { name: 'Alpha', killY: -11 }, 'b.json': { name: 'Beta', killY: -12, delayMs: 800 }, 'c.json': { name: 'Gamma', killY: -13, delayMs: 300 } },
    });
    await page.goto('/');
    await onLevel(page, 'a');
    const select = page.getByRole('combobox');
    await select.selectOption('b');
    await select.selectOption('c');
    await select.selectOption('b');   // last pick: slowest of them
    await expect(page.getByText('Beta', { exact: true })).toBeVisible();
    await page.waitForTimeout(600);
    await onLevel(page, 'b');
    await expect(page.getByText('Beta', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.__stub.loaded.at(-1))).toBe(hashWithKillY(-12));
  });
});

test.describe('audio context', () => {
  test('every AudioContext but the live one is closed (StrictMode mounts the app twice in dev)', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __audio: { created: number; closed: number }; AudioContext: typeof AudioContext };
      w.__audio = { created: 0, closed: 0 };
      const Native = w.AudioContext;
      w.AudioContext = class extends Native {
        constructor(...args: ConstructorParameters<typeof Native>) {
          super(...args);
          w.__audio.created++;
        }
        close() {
          w.__audio.closed++;
          return super.close();
        }
      };
    });
    await routeWasmStub(page, { levelName: 'Audio Level' }, { manifest: MANIFEST });
    await page.goto('/');
    await onLevel(page, 'a');
    const counts = await page.evaluate(() => (window as unknown as { __audio: { created: number; closed: number } }).__audio);
    expect(counts.created).toBeGreaterThanOrEqual(2);  // the dev double mount
    expect(counts.created - counts.closed).toBe(1);
  });
});
