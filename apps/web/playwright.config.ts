import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 8099);
export const devPort = Number(process.env.E2E_DEV_PORT ?? 5174);
// E2E_BASE_URL runs the suite against a server that's already up (e.g. the Docker image on a
// fresh /config) instead of starting one on a temporary database.
const external = process.env.E2E_BASE_URL?.replace(/\/$/, "");
const baseURL = external ?? `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "e2e",
  // One server, one database: the specs build on each other (setup → import → pages).
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 60_000,
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1360, height: 900 } },
    },
  ],
  webServer: [
    ...(external
      ? []
      : [
          {
            command: "node e2e/server.mjs",
            url: `http://127.0.0.1:${port}/api/health`,
            reuseExistingServer: false,
            timeout: 60_000,
            // SIGTERM (not the default SIGKILL) lets e2e/server.mjs delete its temp config folder.
            gracefulShutdown: { signal: "SIGTERM" as const, timeout: 5_000 },
          },
        ]),
    {
      // The Vite dev server, cold (`--force` empties the dependency cache), proxying /api to
      // the same API. 03-dev-smoke loads every page through it: dev-only bundling bugs
      // (e.g. two ECharts copies) don't show up in the production build.
      command: `vite --port ${devPort} --strictPort --force`,
      url: `http://127.0.0.1:${devPort}/`,
      env: { COACHPOTATO_API: baseURL },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
