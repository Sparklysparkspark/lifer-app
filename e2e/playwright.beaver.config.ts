// Beaver's first run: the production build served as the Beaver build (LIFER_APP_BUILD), a fresh
// server per project (package.json's test:e2e:beaver runs them one after the other). See
// docs/docs/contributing/testing.md.
import { defineConfig, devices } from "@playwright/test";
import { API_PORT, BASE_URL } from "./support/constants";

const CI = !!process.env.CI;

export default defineConfig({
  testDir: "beaver",
  outputDir: "../test-results/beaver",
  workers: 1,
  fullyParallel: false,
  forbidOnly: CI,
  // A retry would find the account already made.
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: CI
    ? [["github"], ["list"], ["html", { open: "never", outputFolder: "../playwright-report/beaver" }]]
    : [["list"], ["html", { open: "never", outputFolder: "../playwright-report/beaver" }]],
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
    locale: "en-US",
    timezoneId: "UTC",
  },
  projects: [
    { name: "beaver-general", testMatch: "general.spec.ts" },
    { name: "beaver-wildlife", testMatch: "wildlife.spec.ts" },
    { name: "beaver-vehicles", testMatch: "vehicles.spec.ts" },
    { name: "beaver-sports", testMatch: "sports.spec.ts" },
  ],
  webServer: {
    command: "npx tsx support/startServer.ts",
    url: `${BASE_URL}/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: "ignore",
    stderr: "pipe",
    gracefulShutdown: { signal: "SIGTERM", timeout: 20_000 },
    env: { E2E_PORT: String(API_PORT), LIFER_APP_BUILD: "beaver" },
  },
});
