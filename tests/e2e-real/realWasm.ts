import { expect, type Locator, type Page } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { E2ePlayOutcome } from '../../src/game/e2eHook';

/** Shared plumbing of the real-WASM lane: open the page with the hook, count console noise, judge a frame. */

/** Console errors that are the browser's doing, not the game's (an autoplay-blocked AudioContext, headless GL notes). */
const ALLOWED_CONSOLE = [
  /AudioContext was not allowed to start/i,
  /autoplay/i,
  /GPU stall due to ReadPixels/i,
  /Automatic fallback to software WebGL/i,
];

export type Noise = { errors: string[] };

export const watchConsole = (page: Page): Noise => {
  const noise: Noise = { errors: [] };
  page.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error' && !ALLOWED_CONSOLE.some((pattern) => pattern.test(text))) noise.errors.push(`console: ${text}`);
  });
  page.on('pageerror', (error) => noise.errors.push(`pageerror: ${error.message}`));
  return noise;
};

/** Open the production build with the hook; resolves once the module, the first level and the loop are up. */
export const openGame = async (page: Page): Promise<void> => {
  await page.goto('/?e2e');
  await page.waitForFunction(() => window.__bv?.ready === true, undefined, { timeout: 60_000 });
};

/** Two animation frames, so a just-loaded level has been drawn at least once. */
export const nextFrames = (page: Page, count = 3): Promise<void> =>
  page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise((resolve) => requestAnimationFrame(resolve)); }, count);

export const canvasOf = (page: Page): Locator => page.locator('canvas').first();

/**
 * How many distinct (quantized) colours the canvas shows, from a real screenshot of it: a cleared or never-drawn WebGL
 * canvas is one flat colour; any level has sky, platforms and a dog.
 */
export const distinctColors = async (page: Page): Promise<number> => {
  const png = await canvasOf(page).screenshot();
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const scratch = document.createElement('canvas');
    scratch.width = bitmap.width;
    scratch.height = bitmap.height;
    const context = scratch.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, scratch.width, scratch.height);
    const seen = new Set<number>();
    for (let i = 0; i < data.length; i += 4) seen.add(((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4));
    return seen.size;
  }, png.toString('base64'));
};

export const expectDrawn = async (page: Page, what: string): Promise<void> => {
  expect(await distinctColors(page), `${what}: the canvas looks blank`).toBeGreaterThan(8);
};

export const levelIds = (page: Page): Promise<string[]> => page.evaluate(() => window.__bv!.levels());

// --- Golden replays (tests/replays/*.replay) ----------------------------------------------------------------

export type GoldenFile = { id: string; code: string; counts: { ticks: number; respawns: number; collected: number; collectibles: number } };

const REPLAYS = fileURLToPath(new URL('../replays/', import.meta.url));

export const readGoldens = (): GoldenFile[] =>
  readdirSync(REPLAYS)
    .filter((name) => name.endsWith('.replay'))
    .sort()
    .map((name) => {
      const lines = readFileSync(`${REPLAYS}${name}`, 'utf8').split('\n');
      const header = /ticks=(\d+) respawns=(\d+) collected=(\d+)\/(\d+)/.exec(lines.filter((line) => line.startsWith('#')).join('\n'));
      if (!header) throw new Error(`${name} has no "# ticks=N respawns=N collected=a/b" comment`);
      return {
        id: name.slice(0, -'.replay'.length),
        code: lines.filter((line) => !line.startsWith('#')).join('').trim(),
        counts: { ticks: Number(header[1]), respawns: Number(header[2]), collected: Number(header[3]), collectibles: Number(header[4]) },
      };
    });

export const playGolden = (page: Page, golden: GoldenFile): Promise<E2ePlayOutcome> =>
  page.evaluate(([id, code]) => window.__bv!.play(id, code), [golden.id, golden.code] as const);
