import process from "node:process";

import { defineConfig } from "@playwright/test";

const PORT = 5199;
const BASE = `http://localhost:${PORT}`;

// Smoke-level end-to-end checks: app boots, stubbed APIs drive the search
// and forecast flows. Not a substitute for the unit suite.
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: BASE,
    // The dev server registers a service worker whose network thread
    // bypasses page.route, which made every API stub a no-op. The app
    // under test is independent of the SW for these smoke checks.
    serviceWorkers: "block",
  },
  webServer: {
    command: `pnpm dev --port ${PORT}`,
    url: BASE,
    timeout: 120_000,
    reuseExistingServer: !process.env.CI,
  },
});
