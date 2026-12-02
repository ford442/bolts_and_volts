import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { routeWasmStub } from './wasmStub';

test('level loads select manifest music or the default, without reloading on keydown', async ({ page }) => {
  const requests: string[] = [];
  const warnings: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (['/custom-music.mp3', '/background-music.mp3', '/missing-music.mp3'].includes(path)) requests.push(path);
  });
  page.on('console', (message) => {
    if (message.type() === 'warning') warnings.push(message.text());
  });
  await page.route('**/custom-music.mp3', (route) => route.fulfill({
    path: fileURLToPath(new URL('../../public/background-music.mp3', import.meta.url)),
    contentType: 'audio/mpeg',
  }));
  await page.route('**/missing-music.mp3', (route) => route.fulfill({ status: 404, body: '' }));
  await routeWasmStub(page, { levelName: 'Music Test Level' }, {
    manifest: {
      levels: [
        { id: 'custom', file: 'custom.json', music: ' ./custom-music.mp3 ' },
        { id: 'default', file: 'default.json', music: ' ' },
        { id: 'missing', file: 'missing.json', music: './missing-music.mp3' },
      ],
    },
  });

  await page.goto('/');
  await expect(page.getByTestId('reset-progress')).toHaveText('Reset progress (0/3)');
  await expect.poll(() => requests).toEqual(['/custom-music.mp3']);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await page.getByRole('combobox').selectOption('default');
  await expect.poll(() => requests).toEqual(['/custom-music.mp3', '/background-music.mp3']);

  await page.getByRole('combobox').selectOption('missing');
  await expect(page.getByText('level: missing (missing)')).toBeVisible();
  await expect.poll(() => warnings.join('\n')).toContain('./missing-music.mp3');
  expect(requests).toEqual(['/custom-music.mp3', '/background-music.mp3', '/missing-music.mp3']);
});
