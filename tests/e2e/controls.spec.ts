import { expect, test, type Page } from '@playwright/test';
import { BINDINGS_KEY } from '../../src/game/bindings';
import { routeWasmStub } from './wasmStub';

const open = async (page: Page) => {
  await routeWasmStub(page, { levelName: 'Controls Level' });
  await page.goto('/');
  await expect(page.getByText('Controls Level')).toBeVisible();
};

const input = (page: Page) => page.evaluate(() => window.__stub.input);
const updates = (page: Page) => page.evaluate(() => window.__stub.updates);
const switches = (page: Page) => page.evaluate(() => window.__stub.switches);
const storedBindings = (page: Page) => page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? 'null'), BINDINGS_KEY);

/** Let the game loop run a few frames. */
const settle = async (page: Page) => {
  const before = await updates(page);
  await expect.poll(() => updates(page)).toBeGreaterThan(before + 5);
};

test.describe('rebinding', () => {
  test('a rebound jump key jumps, the old one does not, and the choice survives a reload', async ({ page }) => {
    await open(page);
    await page.getByTestId('open-settings').click();
    await expect(page.getByTestId('settings-overlay')).toBeVisible();

    // Replace Space on Jump by W.
    await page.getByTestId('bind-keyboard-jump-Space').click();
    await expect(page.getByTestId('bind-keyboard-jump-Space')).toHaveText('press a key…');
    await page.keyboard.press('KeyW');
    await expect(page.getByTestId('bind-keyboard-jump-KeyW')).toBeVisible();
    await expect(page.getByTestId('bind-keyboard-jump-Space')).toHaveCount(0);
    expect((await storedBindings(page)).keyboard.jump).toEqual(['KeyW']);

    // Escape closes the settings (and does not resume or pause the game behind them).
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('settings-overlay')).toBeHidden();
    await expect(page.getByTestId('pause-overlay')).toBeHidden();  // opened from play: closing resumes the game

    await page.keyboard.down('KeyW');
    await expect.poll(async () => (await input(page))?.jump).toBe(true);
    await page.keyboard.up('KeyW');
    await expect.poll(async () => (await input(page))?.jump).toBe(false);

    await page.keyboard.down('Space');
    await settle(page);
    expect((await input(page))?.jump).toBe(false);
    await page.keyboard.up('Space');

    await page.reload();
    await expect(page.getByText('Controls Level')).toBeVisible();
    await page.keyboard.down('KeyW');
    await expect.poll(async () => (await input(page))?.jump).toBe(true);
  });

  test('a key that another action uses is taken from it, and the table says so', async ({ page }) => {
    await open(page);
    await page.getByTestId('open-settings').click();
    await page.getByTestId('bind-keyboard-ability-add').click();
    await page.keyboard.press('Space');  // Jump's key
    await expect(page.getByTestId('bindings-message')).toContainText(/Jump/);
    const stored = await storedBindings(page);
    expect(stored.keyboard.ability).toContain('Space');
    expect(stored.keyboard.jump).not.toContain('Space');
  });

  test('the game keys do nothing while a binding is being captured', async ({ page }) => {
    await open(page);
    await page.getByTestId('open-settings').click();
    await page.getByTestId('bind-keyboard-ability-add').click();
    const switchesBefore = await switches(page);
    await page.keyboard.press('KeyC');  // Swap's key: it is the new Ability key, not a swap
    await page.getByTestId('settings-close').click();
    await settle(page);
    expect(await switches(page)).toBe(switchesBefore);
    expect((await storedBindings(page)).keyboard.ability).toContain('KeyC');
  });
});

test.describe('touch controls', () => {
  test('are hidden with a keyboard, and shown when switched on in the settings', async ({ page }) => {
    await open(page);
    await expect(page.getByTestId('touch-controls')).toHaveCount(0);

    await page.getByTestId('open-settings').click();
    await page.getByTestId('touch-mode').selectOption('on');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('touch-controls')).toBeVisible();
    expect((await storedBindings(page)).touch).toBe('on');
  });

  test('buttons hold and release actions, and a tap on Switch is one swap', async ({ page }) => {
    await open(page);
    await page.getByTestId('open-settings').click();
    await page.getByTestId('touch-mode').selectOption('on');
    await page.getByTestId('settings-close').click();

    const jump = page.getByTestId('touch-jump');
    const box = (await jump.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect.poll(async () => (await input(page))?.jump).toBe(true);
    await page.mouse.up();
    await expect.poll(async () => (await input(page))?.jump).toBe(false);

    // A tap that is over before the next frame still reaches a tick (the press is latched). Dispatched as one
    // synchronous pair, so no frame can run between the touch and the release.
    const before = await switches(page);
    const swapBox = (await page.getByTestId('touch-swap').boundingBox())!;
    await page.getByTestId('touch-swap').evaluate((el, at) => {
      const init = { pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true, clientX: at.x, clientY: at.y };
      el.dispatchEvent(new PointerEvent('pointerdown', init));
      el.dispatchEvent(new PointerEvent('pointerup', init));
    }, { x: swapBox.x + swapBox.width / 2, y: swapBox.y + swapBox.height / 2 });
    await expect.poll(() => switches(page)).toBe(before + 1);
    await settle(page);
    expect(await switches(page)).toBe(before + 1);
  });

  test('the pause button pauses the game', async ({ page }) => {
    await open(page);
    await page.getByTestId('open-settings').click();
    await page.getByTestId('touch-mode').selectOption('on');
    await page.getByTestId('settings-close').click();
    await expect(page.getByTestId('pause-overlay')).toBeHidden();

    const pause = page.getByTestId('touch-pause');
    const box = (await pause.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.getByTestId('pause-overlay')).toBeVisible();
  });
});

test.describe('pausing', () => {
  test('a hidden tab pauses the simulation, and it stays paused when the tab is back', async ({ page }) => {
    await open(page);
    await settle(page);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByTestId('pause-overlay')).toBeVisible();
    const frozen = await updates(page);
    await page.waitForTimeout(300);
    expect(await updates(page)).toBe(frozen);

    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(300);
    expect(await updates(page)).toBe(frozen);  // coming back is the player's call: Resume
    await page.getByRole('button', { name: /Resume/ }).click();
    await settle(page);
  });

  test('Settings opens from the pause screen, and closing it returns to the pause screen', async ({ page }) => {
    await open(page);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('pause-overlay')).toBeVisible();
    await page.getByTestId('pause-settings').click();
    await expect(page.getByTestId('settings-overlay')).toBeVisible();
    await expect(page.getByTestId('pause-overlay')).toBeHidden();
    await page.getByTestId('settings-close').click();
    await expect(page.getByTestId('settings-overlay')).toBeHidden();
    await expect(page.getByTestId('pause-overlay')).toBeVisible();
  });
});
