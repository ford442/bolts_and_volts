import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:43187',
  },
  webServer: [
    {
      command: 'npm exec vite -- --host 127.0.0.1 --port 43187 --strictPort',
      url: 'http://127.0.0.1:43187',
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      // The app served under a subfolder (tests/e2e/subpath.spec.ts).
      command: 'npm exec vite -- --host 127.0.0.1 --port 43188 --strictPort --base /bolts/',
      url: 'http://127.0.0.1:43188/bolts/',
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
