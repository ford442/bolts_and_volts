import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:24187',
    // Only for a machine whose Chromium is not the one Playwright expects (never needed in CI).
    launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH || undefined },
  },
  webServer: [
    {
      command: 'npm exec vite -- --host 127.0.0.1 --port 24187 --strictPort --bypass-lock',
      url: 'http://127.0.0.1:24187',
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      // The app served under a subfolder (tests/e2e/subpath.spec.ts).
      command: 'npm exec vite -- --host 127.0.0.1 --port 24188 --strictPort --bypass-lock --base /bolts/',
      url: 'http://127.0.0.1:24188/bolts/',
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
