import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e', testMatch: 'customer-payments.local.spec.ts',
  fullyParallel: false, workers: 1, retries: 0, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:4310', headless: true, launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH } },
  webServer: {
    command: 'npx vite --config e2e/customer-payments.vite.mjs',
    url: 'http://127.0.0.1:4310/e2e/fixtures/customer-payments.html',
    reuseExistingServer: true,
  },
});
