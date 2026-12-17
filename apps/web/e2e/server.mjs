// Starts the API serving the built web app on a fresh, temporary database (Playwright webServer).
// Cross-platform: plain Node, no shell.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { E2E_INBOX } from "./paths.ts";

const here = import.meta.dirname;
const configDir = mkdtempSync(join(tmpdir(), "coachpotato-e2e-"));
rmSync(E2E_INBOX, { recursive: true, force: true });
mkdirSync(E2E_INBOX);
const child = spawn(process.execPath, [resolve(here, "../../api/src/main.ts")], {
  stdio: "inherit",
  env: {
    ...process.env,
    PORT: process.env.E2E_PORT ?? "8099",
    HOST: "127.0.0.1",
    CONFIG_DIR: configDir,
    INBOX_DIR: E2E_INBOX,
    INBOX_POLL_MS: "1000",
    // The specs sign in a dozen times within a minute from one address; the default (10) is
    // covered by the API tests.
    AUTH_RATE_PER_MIN: "1000",
    // Every page load sends a browser-log batch; the suite loads far more than 60 a minute.
    CLIENT_LOG_RATE_PER_MIN: "1000",
    // Rate sources (SPEC §4.15) answer from saved snapshots: the tests never go online.
    COACHPOTATO_RATE_FIXTURES: resolve(here, "../../../tests/fixtures/rates"),
    WEB_DIST: resolve(here, "../dist"),
    LOG_LEVEL: "warn",
  },
});
// The config folder (database, archived uploads, backups) goes when the server does.
const cleanup = () => {
  rmSync(configDir, { recursive: true, force: true, maxRetries: 5 });
  rmSync(E2E_INBOX, { recursive: true, force: true, maxRetries: 5 });
};
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => {
  cleanup();
  process.exit(code ?? 0);
});
