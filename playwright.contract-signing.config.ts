import { defineConfig } from "@playwright/test";

// Synthetic local contracts only. No customer records, signatures, or payments.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "contract-signing.local.spec.ts",
  workers: 1,
  reporter: "list",
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: {
    command: "node_modules/.bin/vite --config e2e/contract-signing.vite.mjs",
    url: "http://127.0.0.1:4288/e2e/fixtures/contract-signing.html",
    reuseExistingServer: !process.env.CI,
  },
});
