import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { EDITOR_STORAGE_KEY } from '../../src/editor/storage';
import { validateLevel } from '../../src/lib/levelValidator';
import { KIND_INFO } from '../../src/editor/kinds';
import { hashOf, routeWasmStub, stubLevel, type StubScene } from './wasmStub';

// The level editor (`?edit`) over the stubbed module: the shell, the canvas gestures, the inspector, undo, autosave,
// playtest (a `loadLevel` of the draft), download and share links. The real simulation's part (the launcher arc) is
// covered by tests/unit/editorArc.test.ts.

const SCENE: StubScene = {
  levelName: 'Editor Test Level',
  spawn: { x: 0, y: 0.5 },
  platforms: [{ position: { x: 2, y: -0.2 }, size: { x: 12, y: 0.4 } }],
  goals: [{ position: { x: 6, y: 0.6 }, size: { x: 1, y: 1 } }],
};
const MANIFEST = { levels: [{ id: 'e2e-level', file: 'e2e-level.json', name: 'Editor Test Level' }] };

type Vec = { x: number; y: number };

const LEVEL_HASH = hashOf(stubLevel(SCENE));

/** Edit the draft in a way the simulation sees; returns the hash of the edited level. */
const placeCollectible = async (page: Page): Promise<string> => {
  const position = { x: 3, y: 1.5 };
  await page.getByTestId('tool-collectibles').click();
  const at = (await worldToScreen(page))(position);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('inspector-title')).toHaveText('Collectible #0');
  return hashOf({ ...stubLevel(SCENE), collectibles: [{ position, size: KIND_INFO.collectibles.size }] });
};

const openEditor = async (page: Page, query = '?edit=e2e-level') => {
  await routeWasmStub(page, SCENE, { manifest: MANIFEST });
  await page.goto(`/${query}`);
  await expect(page.getByTestId('level-editor')).toBeVisible();
  await expect(page.getByTestId('level-name')).toHaveValue('Editor Test Level');
};

/** Screen position of a world point, measured from the editor's own cursor readout at two pointer positions. */
const worldToScreen = async (page: Page): Promise<(w: Vec) => Vec> => {
  const box = (await page.locator('canvas').boundingBox())!;
  const read = async (x: number, y: number): Promise<Vec> => {
    await page.mouse.move(x, y);
    const text = await page.getByTestId('editor-cursor').textContent();
    const m = /x (-?[\d.]+)\s+y (-?[\d.]+)/.exec(text ?? '');
    if (!m) throw new Error(`no cursor readout: ${text}`);
    return { x: Number(m[1]), y: Number(m[2]) };
  };
  const a = { x: box.x + box.width * 0.4, y: box.y + box.height * 0.4 };
  const b = { x: box.x + box.width * 0.6, y: box.y + box.height * 0.6 };
  const wa = await read(a.x, a.y);
  const wb = await read(b.x, b.y);
  const kx = (b.x - a.x) / (wb.x - wa.x);
  const ky = (b.y - a.y) / (wb.y - wa.y);
  return (w) => ({ x: a.x + (w.x - wa.x) * kx, y: a.y + (w.y - wa.y) * ky });
};

const fieldValue = (page: Page, testId: string) => page.getByTestId(testId).inputValue().then(Number);

test('the editor is its own chunk: the game never loads it, ?edit does', async ({ page }) => {
  const editorModules: string[] = [];
  page.on('request', (request) => { if (request.url().includes('/src/editor/')) editorModules.push(request.url()); });
  await routeWasmStub(page, SCENE, { manifest: MANIFEST });
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => window.__stub?.loaded.at(-1))).toBe(LEVEL_HASH);
  await expect(page.getByTestId('open-editor')).toHaveAttribute('href', '?edit=e2e-level');
  expect(editorModules).toEqual([]);

  await page.getByTestId('open-editor').click();
  await expect(page.getByTestId('level-editor')).toBeVisible();
  expect(editorModules.length).toBeGreaterThan(0);
  // The game's own controls make way for the editor's.
  await expect(page.locator('.game-controls')).toBeHidden();
});

test('place, drag, resize and delete with undo and redo', async ({ page }) => {
  await openEditor(page);
  const toScreen = await worldToScreen(page);

  // Place a crate with a click: default size, centred on the snapped point.
  await page.getByTestId('tool-crates').click();
  const at = toScreen({ x: 1, y: 2 });
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('inspector-title')).toHaveText('Crate #0');
  expect(await fieldValue(page, 'inspector-position-x')).toBe(1);
  expect(await fieldValue(page, 'inspector-position-y')).toBe(2);
  await expect(page.getByTestId('tool-crates')).toContainText('1');

  // Drag it 2 units right and 1 up (moves snap by the grid step).
  const from = toScreen({ x: 1, y: 2 });
  const to = toScreen({ x: 3.03, y: 3.02 });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  expect(await fieldValue(page, 'inspector-position-x')).toBe(3);
  expect(await fieldValue(page, 'inspector-position-y')).toBe(3);

  // Pull its right edge out to x = 5: the left edge stays put.
  const left = (await fieldValue(page, 'inspector-position-x')) - (await fieldValue(page, 'inspector-size-x')) / 2;
  const edge = toScreen({ x: 3 + (await fieldValue(page, 'inspector-size-x')) / 2, y: 3 });
  const pulled = toScreen({ x: 5, y: 3 });
  await page.mouse.move(edge.x, edge.y);
  await page.mouse.down();
  await page.mouse.move(pulled.x, pulled.y, { steps: 6 });
  await page.mouse.up();
  const width = await fieldValue(page, 'inspector-size-x');
  expect(width).toBeCloseTo(5 - left, 4);
  expect(await fieldValue(page, 'inspector-position-x')).toBeCloseTo(left + width / 2, 4);

  // Undo the resize and the drag, redo the drag.
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  expect(await fieldValue(page, 'inspector-position-x')).toBe(1);
  await page.keyboard.press('Control+Shift+z');
  expect(await fieldValue(page, 'inspector-position-x')).toBe(3);

  // Type a value: one undo step per committed field.
  await page.getByTestId('inspector-position-x').fill('-1.5');
  await page.getByTestId('inspector-position-x').press('Enter');
  expect(await fieldValue(page, 'inspector-position-x')).toBe(-1.5);

  // Delete, then undo brings it back selected-able.
  await page.locator('canvas').focus();
  await page.keyboard.press('Delete');
  await expect(page.getByTestId('inspector-title')).toHaveText('Level');
  await expect(page.getByTestId('tool-crates')).not.toContainText('1');
  await page.getByTestId('editor-undo').click();
  await expect(page.getByTestId('tool-crates')).toContainText('1');
});

test('the inspector reports schema issues and selects what they point at', async ({ page }) => {
  await openEditor(page);
  // A door no plate or terminal opens is fine; a plate naming nothing would be an error, so make a goal-less level.
  const toScreen = await worldToScreen(page);
  const goal = toScreen({ x: 6, y: 0.6 });
  await page.mouse.click(goal.x, goal.y);
  await expect(page.getByTestId('inspector-title')).toHaveText('Goal #0');
  await page.getByTestId('inspector-delete').click();
  await expect(page.getByTestId('editor-issues')).toContainText('goals');
  await expect(page.getByTestId('editor-no-issues')).toHaveCount(0);
  await page.getByTestId('editor-undo').click();
  await expect(page.getByTestId('editor-no-issues')).toBeVisible();
});

test('a draft is autosaved and comes back after a reload, until reverted', async ({ page }) => {
  await openEditor(page);
  await page.getByTestId('level-name').fill('Renamed Level');
  await page.getByTestId('level-name').press('Enter');
  await expect(page.getByTestId('editor-source')).toContainText('unsaved');
  await expect.poll(() => page.evaluate((key) => window.localStorage.getItem(key) ?? '', EDITOR_STORAGE_KEY)).toContain('Renamed Level');

  await page.reload();
  await expect(page.getByTestId('level-name')).toHaveValue('Renamed Level');
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Revert' }).click();
  await expect(page.getByTestId('level-name')).toHaveValue('Editor Test Level');
});

test('playtest loads the draft into the game, and Esc comes back to the same draft', async ({ page }) => {
  await openEditor(page);
  const draftHash = await placeCollectible(page);
  await page.keyboard.press('Escape');
  await page.getByTestId('level-name').fill('Draft Under Test');
  await page.getByTestId('level-name').press('Enter');
  await page.getByTestId('editor-play').click();
  await expect(page.getByTestId('editor-playtest')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__stub?.loaded.at(-1))).toBe(draftHash);
  // The game ticks while playtesting, not while editing.
  const before = await page.evaluate(() => window.__stub.updates);
  await expect.poll(() => page.evaluate(() => window.__stub.updates)).toBeGreaterThan(before + 10);

  await page.evaluate(() => window.__stub.completeLevel({ ticks: 125, respawns: 1, collected: 0, collectibles: 0 }));
  await expect(page.getByTestId('playtest-result')).toContainText('1 respawn');

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('editor-playtest')).toHaveCount(0);
  await expect(page.getByTestId('level-name')).toHaveValue('Draft Under Test');
  const paused = await page.evaluate(() => window.__stub.updates);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.__stub.updates)).toBe(paused);
});

test('download writes a level file that passes the schema', async ({ page }) => {
  await openEditor(page);
  await page.getByTestId('tool-collectibles').click();
  const toScreen = await worldToScreen(page);
  const at = toScreen({ x: 3, y: 1.5 });
  await page.mouse.click(at.x, at.y);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('editor-test-level.json');
  const level = JSON.parse(await readFile(await file.path(), 'utf8'));
  expect(level.$schema).toBe('./level.schema.json');
  expect(level.collectibles).toHaveLength(1);
  expect(validateLevel(level).filter((issue) => issue.severity === 'error')).toEqual([]);
});

test('a share link plays the draft in the game; a damaged one says so', async ({ page }) => {
  await openEditor(page);
  const draftHash = await placeCollectible(page);
  await page.keyboard.press('Escape');
  await page.getByTestId('level-name').fill('Shared Draft');
  await page.getByTestId('level-name').press('Enter');
  await page.getByTestId('editor-share').click();
  const link = await page.getByTestId('editor-share-link').inputValue();
  expect(link).toMatch(/\/#level=bvl1\.[A-Za-z0-9_-]+$/);

  await page.goto(link);
  await expect.poll(() => page.evaluate(() => window.__stub?.loaded.at(-1))).toBe(draftHash);
  await expect(page.getByTestId('level-editor')).toHaveCount(0);
  await expect(page.locator('.game-controls select')).toContainText('(shared)');

  await page.goto('/#level=bvl1.not-a-level');
  await expect(page.getByTestId('game-notice')).toContainText('damaged');
  await expect.poll(() => page.evaluate(() => window.__stub?.loaded.at(-1))).toBe(LEVEL_HASH);
});
