import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { routeWasmModule } from './wasmStub';

// playwright.config.ts starts a second dev server with `--base /bolts/`, the way a deployment under a subfolder
// serves the app. Only the WASM module is stubbed: the manifest, the level files and every texture come from that
// server, so a request that ignores the base (`/levels/...`) fails here as it would in production.
const ORIGIN = 'http://127.0.0.1:43188';
const BASE = '/bolts/';

test('manifest and level files are fetched from under the base path', async ({ page }) => {
  const levelRequests: string[] = [];
  const failures: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.includes('/levels/')) levelRequests.push(pathname);
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.origin === ORIGIN && url.pathname !== '/favicon.ico' && response.status() >= 400) failures.push(`${response.status()} ${url.pathname}`);
  });

  await routeWasmModule(page, { levelName: 'Subpath Level' });
  await page.goto(`${ORIGIN}${BASE}`);

  // The real manifest, not the one-entry fallback that a failed fetch falls back to.
  const manifest = JSON.parse(readFileSync('public/levels/manifest.json', 'utf8')) as { levels: { id: string }[] };
  expect(manifest.levels.length).toBeGreaterThan(1);
  await expect(page.getByRole('combobox').locator('option')).toHaveCount(manifest.levels.length);
  await expect(page.getByTestId('boot-overlay')).toHaveCount(0);  // the first level is in, the level select is live
  await expect(page.getByText(`level: ${manifest.levels[0].id} (${manifest.levels[0].id})`)).toBeVisible();

  // A level with background and decor textures, which load relative to the page.
  await page.getByRole('combobox').selectOption('demo-decor');
  await expect(page.getByText('level: demo-decor (demo-decor)')).toBeVisible();
  await expect(page.getByTestId('boot-overlay')).toHaveCount(0);

  expect(levelRequests).toEqual([
    `${BASE}levels/manifest.json`,
    `${BASE}levels/${manifest.levels[0].id}.json`,
    `${BASE}levels/demo-decor.json`,
  ]);
  expect(failures).toEqual([]);
});
