import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { routeWasmStub, type StubScene } from './wasmStub';

const open = async (page: Parameters<typeof routeWasmStub>[0], scene: Partial<StubScene> = {}) => {
  await routeWasmStub(page, { levelName: 'HUD Level', ...scene });
  await page.goto('/');
  await expect(page.getByText('HUD Level')).toBeVisible();
};

test('the HUD names the character and its ability, and C switches both', async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('hud-character')).toHaveText('Bolts');
  await expect(page.getByTestId('hud-ability')).toHaveText('Ground Pound');

  await page.keyboard.press('c');
  await expect(page.getByTestId('hud-character')).toHaveText('Volts');
  await expect(page.getByTestId('hud-ability')).toHaveText('Hover');

  await page.keyboard.press('c');
  await expect(page.getByTestId('hud-character')).toHaveText('Bolts');
});

test('the HUD shows ready, active and cooldown with the bar from the snapshot', async ({ page }) => {
  const hud = page.getByTestId('ability-hud');
  const bar = page.getByRole('progressbar', { name: 'Ability cooldown' });

  await open(page);
  await expect(page.getByTestId('hud-state')).toHaveText('Ready');
  await expect(hud).toHaveAttribute('data-state', 'ready');
  await expect(bar).toHaveAttribute('aria-valuenow', '0');
  await page.unrouteAll();

  await open(page, { abilityState: 1, abilityCooldown: 1 });
  await expect(page.getByTestId('hud-state')).toHaveText('Active');
  await expect(hud).toHaveAttribute('data-state', 'active');
  await expect(bar).toHaveAttribute('aria-valuenow', '100');
  await page.unrouteAll();

  await open(page, { abilityState: 2, abilityCooldown: 0.4 });
  await expect(page.getByTestId('hud-state')).toHaveText('Cooldown');
  await expect(hud).toHaveAttribute('data-state', 'cooldown');
  await expect(bar).toHaveAttribute('aria-valuenow', '40');
});

test('every sound in the sound table has an audio file that loads', async ({ page }) => {
  const table = JSON.parse(readFileSync(fileURLToPath(new URL('../../public/audio/sfx.json', import.meta.url)), 'utf8')) as {
    sounds: Record<string, { file: string }>;
  };
  const files = Object.values(table.sounds).map((sound) => sound.file);
  const responses = new Map<string, string>();
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    // Status and type: a missing file must not pass as a 200 HTML fallback that `decodeAudioData` then rejects.
    if (path.startsWith('/audio/')) responses.set(path.slice('/audio/'.length), `${response.status()} ${response.headers()['content-type']}`);
  });
  await open(page);
  await expect.poll(() => files.every((file) => responses.has(file))).toBe(true);
  for (const file of files) expect(responses.get(file), file).toMatch(/^200 audio\//);
});
