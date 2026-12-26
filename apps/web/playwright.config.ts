import { defineConfig } from "@playwright/test";

const SERVER_PORT = 4317;
const CLOSED_PORT = 4318;

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${SERVER_PORT}`,
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    permissions: ["clipboard-read", "clipboard-write"],
  },
  webServer: [
    {
      command:
        "rm -rf ../../data/e2e-pglite && HOST=127.0.0.1 PORT=4317 MARKET_DATA_PROVIDER=demo DEMO_SEED=42 DEMO_VIRTUAL_SPEED=5 DEMO_VIRTUAL_START=2026-12-23T10:30:48-05:00 PGLITE_DIR=../../data/e2e-pglite bun ../server/src/index.ts",
      url: `http://127.0.0.1:${SERVER_PORT}/healthz`,
      reuseExistingServer: false,
      timeout: 90_000,
    },
    {
      command:
        "rm -rf ../../data/e2e-pglite-closed && HOST=127.0.0.1 PORT=4318 MARKET_DATA_PROVIDER=demo DEMO_SEED=42 DEMO_SCENARIO=closed PGLITE_DIR=../../data/e2e-pglite-closed bun ../server/src/index.ts",
      url: `http://127.0.0.1:${CLOSED_PORT}/healthz`,
      reuseExistingServer: false,
      timeout: 90_000,
    },
  ],
});
