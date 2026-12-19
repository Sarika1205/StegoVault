import { defineConfig, devices } from '@playwright/test';

/**
 * e2e runs against the production build (strict CSP, service worker), served
 * under a sub-path like GitHub Pages. Build first: `npm run build`.
 * Locally, set PW_CHANNEL=msedge (or chrome) if the bundled Chromium is blocked.
 */
const channel = process.env.PW_CHANNEL;
const PORT = Number(process.env.PW_PORT ?? 4173);

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}/stegovault/`,
    trace: 'retain-on-failure',
    ...(channel ? { channel } : {}),
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], ...(channel ? { channel } : {}) },
      testIgnore: /mobile\.spec\.ts/,
    },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'], ...(channel ? { channel } : {}) },
      testMatch: /mobile\.spec\.ts/,
    },
  ],
  webServer: {
    command: `node scripts/serve.mjs ${PORT}`,
    url: `http://127.0.0.1:${PORT}/stegovault/`,
    reuseExistingServer: !process.env.CI,
  },
});
