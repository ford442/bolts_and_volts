import { defineConfig } from '@playwright/test';

/**
 * The real-WASM lane: no stub, the production build (`npm run build`) served by `vite preview`, driven through the
 * `?e2e` hook (src/game/e2eHook.ts). Run it with `npm run test:e2e:real`. The stubbed lane (`npm run test:e2e`,
 * playwright.config.ts) stays the fast one; this one proves the built module, the embind surface, the snapshot layout
 * and the shaders still work together.
 *
 * Screenshot baselines (tests/e2e-real/*-snapshots) are pinned to Chromium on SwiftShader (software GL, so no GPU
 * differences), a fixed 1280x720 viewport and a device scale factor of 1. Update them, on Linux, with
 * `npm run test:e2e:real -- --update-snapshots`.
 */
// Below the Linux ephemeral range (32768 up), so a client socket cannot be holding it when the server starts.
const PORT = 24190;

export default defineConfig({
  testDir: './tests/e2e-real',
  timeout: 120_000,
  expect: { timeout: 15_000, toHaveScreenshot: { maxDiffPixelRatio: 0.002 } },
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFileName}/{arg}{ext}',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
    trace: 'off',
    launchOptions: {
      // Only for a machine whose Chromium is not the one Playwright expects (never needed in CI).
      executablePath: process.env.PW_CHROMIUM_PATH || undefined,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    },
  },
  projects: [{ name: 'real-wasm' }],
  webServer: {
    command: `npm exec vite -- preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
