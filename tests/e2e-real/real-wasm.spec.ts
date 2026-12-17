import { expect, test } from '@playwright/test';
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
