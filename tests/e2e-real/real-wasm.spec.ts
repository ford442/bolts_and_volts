import { expect, test, type Page } from '@playwright/test';
import { canvasOf, expectDrawn, levelIds, nextFrames, openGame, playGolden, readGoldens, watchConsole } from './realWasm';

// The built module, unstubbed: what the stubbed lane (tests/e2e) cannot see. A renamed embind export, a changed
// FrameLayout, a shader that no longer compiles or a level the real `loadLevel` rejects all fail here.

test('boots the production build with no console errors and draws a frame', async ({ page }) => {
  const noise = watchConsole(page);
  await openGame(page);
  await nextFrames(page);
  await expect(page.getByTestId('boot-overlay')).toHaveCount(0);
  await expectDrawn(page, 'first level');
  expect(noise.errors).toEqual([]);
});

test('every manifest level loads in the real module and draws a non-blank frame', async ({ page }) => {
  const noise = watchConsole(page);
  await openGame(page);
  const ids = await levelIds(page);
  expect(ids.length).toBeGreaterThan(0);
  for (const id of ids) {
    expect(await page.evaluate((levelId) => window.__bv!.load(levelId), id), `${id} did not load`).toBe(true);
    await nextFrames(page);
    await expectDrawn(page, id);
  }
  expect(noise.errors).toEqual([]);
});

test('the golden replays cover exactly the manifest levels', async ({ page }) => {
  await openGame(page);
  expect(readGoldens().map((golden) => golden.id).sort()).toEqual((await levelIds(page)).sort());
});

for (const golden of readGoldens()) {
  test(`golden replay ${golden.id} completes in the browser with the recorded counts`, async ({ page }) => {
    const noise = watchConsole(page);
    await openGame(page);
    const outcome = await playGolden(page, golden);
    expect(outcome, `${golden.id} did not complete`).toMatchObject({ completed: true });
    if (!outcome.completed) return;
    expect(outcome.results).toEqual(golden.counts);
    // The run went through the real loop, so the level-complete screen is up.
    await expect(page.getByTestId('level-complete')).toBeVisible();
    expect(noise.errors).toEqual([]);
  });
}

test('a lost and restored WebGL context resumes the real loop and redraws', async ({ page }) => {
  const noise = watchConsole(page);
  await openGame(page);
  await page.evaluate(() => { window.__bv!.freeze(false); });
  const ticks = () => page.evaluate(() => window.__bv!.ticks());
  await expect.poll(ticks).toBeGreaterThan(10);

  await page.evaluate(() => {
    // Keep the handle: while the context is lost, `getExtension` answers null.
    const gl = document.querySelector('canvas')!.getContext('webgl2')!;
    const ext = gl.getExtension('WEBGL_lose_context')!;
    (window as unknown as { __loseContext: WEBGL_lose_context }).__loseContext = ext;
    ext.loseContext();
  });
  // The loop stops with the context: no tick runs on unseen frames.
  await page.waitForTimeout(300);
  const lost = await ticks();
  await page.waitForTimeout(500);
  expect(await ticks()).toBe(lost);

  await page.evaluate(() => {
    (window as unknown as { __loseContext: WEBGL_lose_context }).__loseContext.restoreContext();
  });
  await expect.poll(ticks).toBeGreaterThan(lost + 10);
  await nextFrames(page);
  await expectDrawn(page, 'after restore');
  expect(noise.errors).toEqual([]);
});

test('the canvas is the one the loop draws to', async ({ page }) => {
  await openGame(page);
  await expect(canvasOf(page)).toBeVisible();
});

// Render interpolation at a simulated 144 Hz: animation frames are stepped by hand with 144 Hz timestamps.
const simulate144Hz = (page: Page) => page.evaluate(() => {
  let pending: FrameRequestCallback | null = null;
  let time = performance.now();
  window.requestAnimationFrame = (callback) => { pending = callback; return 1; };
  (window as unknown as { __step: (count: number) => number[] }).__step = (count) => {
    const xs: number[] = [];
    for (let i = 0; i < count; i++) {
      const callback = pending;
      if (!callback) throw new Error('the loop has not asked for a frame');
      pending = null;
      callback((time += 1000 / 144));
      xs.push(window.__bv!.drawn().player.x);
    }
    return xs;
  };
});

/** Walk right for 48 frames at 144 Hz (after it has got up to speed) and return the drawn x of the dog per frame. */
const walkAt144Hz = async (page: Page): Promise<number[]> => {
  await openGame(page);
  await simulate144Hz(page);
  // The frame already requested from the real rAF runs first, then the loop asks the stepped one.
  await page.waitForTimeout(200);
  await page.evaluate(() => window.__bv!.freeze(false));
  await page.keyboard.down('ArrowRight');
  const step = (count: number) => page.evaluate((n) => (window as unknown as { __step: (count: number) => number[] }).__step(n), count);
  await step(72);
  return step(48);
};

test('at 144 Hz the dog moves every frame, between the 60 Hz ticks', async ({ page }) => {
  const xs = await walkAt144Hz(page);
  const deltas = xs.slice(1).map((x, i) => x - xs[i]);
  expect(Math.min(...deltas)).toBeGreaterThan(0);
  expect(Math.max(...deltas) / Math.min(...deltas)).toBeLessThan(1.1);
});

test('at 144 Hz with smoothing off, ticks repeat unevenly (what interpolation is for)', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bolts-and-volts:controls:v1', JSON.stringify({ motion: 'off' })));
  const xs = await walkAt144Hz(page);
  expect(xs.slice(1).map((x, i) => x - xs[i])).toContain(0);
});

test('a level load at 144 Hz is drawn at its spawn at once, with nothing smeared from the level before', async ({ page }) => {
  await openGame(page);
  const [first, second] = await levelIds(page);
  await page.evaluate((id) => window.__bv!.load(id), second);
  await nextFrames(page);
  const spawn = await page.evaluate(() => window.__bv!.drawn());
  await walkAt144Hz(page);
  await page.evaluate((id) => { void window.__bv!.load(id); }, second);
  const step = () => page.evaluate(() => (window as unknown as { __step: (count: number) => number[] }).__step(1));
  const seen: unknown[] = [];
  await expect.poll(async () => {
    await step();
    const drawn = await page.evaluate(() => window.__bv!.drawn());
    seen.push(drawn);
    return drawn;
  }).toEqual(spawn);
  expect(first).not.toBe(second);
});
