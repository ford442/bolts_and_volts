import { expect, test, type Page } from '@playwright/test';
import { PROGRESS_KEY } from '../../src/game/session';
import { routeWasmStub } from './wasmStub';

const MANIFEST = {
  levels: [
    { id: 'a', file: 'a.json', name: 'Alpha', next: 'b' },
    { id: 'b', file: 'b.json', name: 'Beta' },
    { id: 'c', file: 'c.json', name: 'Gamma' },
  ],
};

const onLevel = (page: Page, id: string) => expect(page.getByText(`level: ${id} (${id})`)).toBeVisible();
const resetButton = (page: Page) => page.getByTestId('reset-progress');
const slider = (page: Page) => page.locator('input[type="range"]');

const open = async (page: Page) => {
  await routeWasmStub(page, { levelName: 'Focus Level' }, { manifest: MANIFEST });
  await page.goto('/');
  await onLevel(page, 'a');
  await expect(resetButton(page)).toHaveText('Reset progress (0/3)');
};

const stub = <T,>(page: Page, read: () => T) => page.evaluate(read);
const input = (page: Page) => stub(page, () => window.__stub.input);
const updates = (page: Page) => stub(page, () => window.__stub.updates);
const loaded = (page: Page) => stub(page, () => window.__stub.loaded.length);
const activeTag = (page: Page) => page.evaluate(() => document.activeElement?.tagName ?? null);

/** Let the game loop run a few frames, so anything a key press set off has had time to happen. */
const settle = async (page: Page) => {
  const before = await updates(page);
  await expect.poll(() => updates(page)).toBeGreaterThan(before + 5);
};

/** Hold `code` until the loop reports it held, then release it (a browser acts on Space at keyup, on arrows at keydown). */
const tap = async (page: Page, code: 'Space' | 'ArrowLeft' | 'ArrowRight' | 'ArrowDown', field: 'jump' | 'left' | 'right' | null) => {
  await page.keyboard.down(code);
  if (field) await expect.poll(async () => (await input(page))?.[field]).toBe(true);
  await page.keyboard.up(code);
  await settle(page);
};

test.describe('keys after using a control', () => {
  test('Space jumps and does not press the focused Reset progress button again', async ({ page }) => {
    await open(page);
    await page.evaluate(() => window.__stub.completeLevel());
    await page.getByTestId('complete-next').click();
    await onLevel(page, 'b');
    await expect(resetButton(page)).toHaveText('Reset progress (1/3)');

    // Using the button hands focus back to the game.
    await resetButton(page).click();
    await onLevel(page, 'a');
    await expect(resetButton(page)).toHaveText('Reset progress (0/3)');
    expect(await activeTag(page)).toBe('CANVAS');

    // Finish again, then put focus on the button by force: Space is still the jump and still not a click.
    await page.evaluate(() => window.__stub.completeLevel());
    await page.getByTestId('complete-reload').click();
    await expect(resetButton(page)).toHaveText('Reset progress (1/3)');
    await resetButton(page).focus();
    expect(await activeTag(page)).toBe('BUTTON');
    await tap(page, 'Space', 'jump');
    await expect(resetButton(page)).toHaveText('Reset progress (1/3)');
    expect(await page.evaluate((key) => window.localStorage.getItem(key), PROGRESS_KEY)).not.toBeNull();
  });

  test('arrow keys move the player and do not drive the focused level dropdown', async ({ page }) => {
    await open(page);
    const select = page.getByRole('combobox');
    await select.focus();
    expect(await activeTag(page)).toBe('SELECT');
    const before = await loaded(page);
    await tap(page, 'ArrowRight', 'right');
    await tap(page, 'ArrowDown', null);
    await tap(page, 'ArrowLeft', 'left');
    await expect(select).toHaveValue('a');
    await onLevel(page, 'a');
    expect(await loaded(page)).toBe(before);
  });

  test('arrow keys do not move the focused volume slider', async ({ page }) => {
    await open(page);
    await slider(page).focus();
    const volume = await slider(page).inputValue();
    await tap(page, 'ArrowRight', 'right');
    await tap(page, 'ArrowLeft', 'left');
    await tap(page, 'ArrowDown', null);
    await expect(slider(page)).toHaveValue(volume);
  });

  test('picking a level or setting the volume returns focus to the game', async ({ page }) => {
    await open(page);
    await page.getByRole('combobox').selectOption('b');
    await onLevel(page, 'b');
    expect(await activeTag(page)).toBe('CANVAS');

    await slider(page).focus();
    await slider(page).click();
    expect(await activeTag(page)).toBe('CANVAS');
  });
});

test.describe('held keys', () => {
  test('are released when the window loses focus or the tab is hidden', async ({ page }) => {
    await open(page);
    await page.keyboard.down('ArrowRight');
    await expect.poll(async () => (await input(page))?.right).toBe(true);

    await page.evaluate(() => window.dispatchEvent(new Event('blur')));  // alt-tab: no keyup will arrive
    await expect.poll(async () => (await input(page))?.right).toBe(false);

    await page.keyboard.down('Space');  // held again, then the tab goes to the background
    await expect.poll(async () => (await input(page))?.jump).toBe(true);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    // A hidden tab pauses the game, so the loop stops reporting input: look again once it is back and resumed.
    await expect(page.getByTestId('pause-overlay')).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.getByRole('button', { name: /Resume/ }).click();
    await expect(page.getByTestId('pause-overlay')).toBeHidden();
    await expect.poll(async () => (await input(page))?.jump).toBe(false);  // the Space keyup never arrived
  });
});

test.describe('one-shot hotkeys', () => {
  test('Ctrl+R, Alt+digit and Meta+C do nothing; the plain keys still work', async ({ page }) => {
    await open(page);
    await page.evaluate(() => window.__stub.reachCheckpoint(1));
    const checkpoint = () => page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? '{}').checkpoints?.a, PROGRESS_KEY);
    expect(await checkpoint()).toBe(1);
    const loadsBefore = await loaded(page);

    await page.keyboard.press('Control+KeyR');   // the browser's reload, not "restart and forget the checkpoint"
    await page.keyboard.press('Alt+Digit2');
    await page.keyboard.press('Control+Digit2');
    await page.keyboard.press('Meta+KeyC');
    await settle(page);
    expect(await checkpoint()).toBe(1);
    expect(await loaded(page)).toBe(loadsBefore);
    expect(await page.evaluate(() => window.__stub.switches)).toBe(0);
    await onLevel(page, 'a');

    // The same keys, plain.
    await page.keyboard.press('KeyC');  // reaches the simulation as a swap on the next tick
    await expect.poll(() => page.evaluate(() => window.__stub.switches)).toBe(1);
    await page.keyboard.press('KeyR');
    await expect.poll(() => checkpoint()).toBeUndefined();  // restart forgets the saved checkpoint
    await expect.poll(() => loaded(page)).toBe(loadsBefore + 1);
    await page.keyboard.press('Digit2');
    await onLevel(page, 'b');
  });

  test('a held C switches the dog once, not on every auto-repeat', async ({ page }) => {
    await open(page);
    await page.keyboard.down('KeyC');
    await page.keyboard.down('KeyC');  // auto-repeat: the same key down again
    await page.keyboard.down('KeyC');
    await page.keyboard.up('KeyC');
    await settle(page);
    expect(await page.evaluate(() => window.__stub.switches)).toBe(1);
  });

  test('a held R restarts once', async ({ page }) => {
    // Counted as fetches of the level file: restarts that overlap drop all but the last load, so `loadLevel` alone
    // would not show a repeat.
    const fetches: string[] = [];
    page.on('request', (request) => { if (new URL(request.url()).pathname === '/levels/a.json') fetches.push(request.url()); });
    await open(page);
    const before = fetches.length;
    await page.keyboard.down('KeyR');
    await page.keyboard.down('KeyR');
    await page.keyboard.down('KeyR');
    await page.keyboard.up('KeyR');
    await expect.poll(() => fetches.length).toBeGreaterThan(before);
    await page.waitForTimeout(500);  // time for any further (repeat) restarts to be requested
    expect(fetches.length).toBe(before + 1);
  });
});
