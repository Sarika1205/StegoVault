import { defineConfig } from '@playwright/test';

// Extensions need a persistent Chromium context, launched inside the spec itself.
export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  use: { trace: 'retain-on-failure' },
});
