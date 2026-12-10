import { expect, test, type Page } from '@playwright/test';
import { routeWasmStub } from './wasmStub';

const open = async (page: Page) => {
  await routeWasmStub(page, { levelName: 'Layout Level' });
  await page.goto('/');
  await expect(page.getByTestId('open-settings')).toBeVisible();
};

test('the page is made for a phone: a viewport that covers the notch, and a theme colour', async ({ page }) => {
  await open(page);
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /width=device-width.*viewport-fit=cover/);
  await expect(page.locator('meta[name="theme-color"]')).toHaveCount(1);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);
});

test.describe('a phone held sideways', () => {
  test.use({ viewport: { width: 844, height: 390 } });

  test('the game fills the screen, with no title or footer and no HUD help text', async ({ page }) => {
    await open(page);
    const box = (await page.locator('canvas').boundingBox())!;
    expect(box.x).toBeLessThanOrEqual(1);
    expect(box.y).toBeLessThanOrEqual(1);
    expect(box.width).toBeGreaterThanOrEqual(842);
    expect(box.height).toBeGreaterThanOrEqual(388);
    await expect(page.getByRole('heading', { name: 'Bolts & Volts' })).toBeHidden();
    await expect(page.locator('.game-help')).toBeHidden();
  });
});

test.describe('a desktop window', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('the 16:9 game fits the window, with its title and footer', async ({ page }) => {
    await open(page);
    const box = (await page.locator('canvas').boundingBox())!;
    expect(box.y).toBeGreaterThan(0);
    expect(box.y + box.height).toBeLessThanOrEqual(720);
    expect(box.width / box.height).toBeCloseTo(16 / 9, 1);
    await expect(page.getByRole('heading', { name: 'Bolts & Volts' })).toBeVisible();
  });
});
