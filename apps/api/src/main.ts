import { randomBytes } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildApp } from "./app.ts";
import { writeAudit } from "./audit.ts";
import { purgeExpiredSessions } from "./auth/sessions.ts";
import { loadConfig } from "./config.ts";
import { MigrationError, openDbHandle } from "./db/index.ts";
import { InboxWatcher } from "./inbox.ts";
import { createBackup, lastNightlyLocalDate } from "./ops/index.ts";
import { ensureTariffSeeds, getSetting } from "./settings.ts";
import { APP_VERSION } from "./version.ts";

const config = loadConfig();
let handle: ReturnType<typeof openDbHandle>;
try {
  handle = openDbHandle(join(config.configDir, "coachpotato.db"));
} catch (e) {
  if (!(e instanceof MigrationError)) throw e;
  console.error(`coachpotato: ${e.message}`);
  process.exit(1);
}
const db = handle.db;
ensureTariffSeeds(db);

// The CLI talks to a running server through this file (SPEC OPS-5): loopback only, with a
// fresh random token per start, readable only by the user the server runs as.
const controlFile = join(config.configDir, "control.json");
const controlToken = randomBytes(32).toString("hex");
const app = await buildApp(handle, config, { controlToken });

writeAudit(db, {
  actor: { type: "system", name: "server" },
  action: "system.start",
  after: { version: APP_VERSION },
});

let inbox: InboxWatcher | undefined;
if (config.inboxDir) {
  inbox = new InboxWatcher(db, {
    inboxDir: config.inboxDir,
    configDir: config.configDir,
    log: app.log,
  });
  inbox.start(config.inboxPollMs);
  app.log.info({ inbox: config.inboxDir, everyMs: config.inboxPollMs }, "inbox watcher started");
  // First scan now, so an unusable inbox is reported at startup (it pauses; it never stops the server).
  void inbox.scan();
}

const purge = setInterval(() => purgeExpiredSessions(db), 3_600_000);
purge.unref();

/** Nightly backup (OPS-1): once per local day, at or after the configured hour. */
function nightlyTick() {
  try {
    if (!getSetting(db, "backup.nightly")) return;
    const now = Temporal.Now.zonedDateTimeISO("America/Toronto");
    if (now.hour < getSetting(db, "backup.hour")) return;
    if (lastNightlyLocalDate(config) === now.toPlainDate().toString()) return;
    const b = createBackup(
      { handle, configDir: config.configDir, backupCopyDir: config.backupCopyDir },
      "nightly",
      { actor: { type: "system", name: "scheduler" } },
    );
    app.log.info({ backup: b.filename }, "nightly backup written");
  } catch (e) {
    app.log.error({ err: e }, "nightly backup failed");
  }
}
const nightly = setInterval(nightlyTick, 5 * 60_000);
nightly.unref();

async function shutdown(signal: string) {
  app.log.info({ signal }, "shutting down");
  inbox?.stop();
  clearInterval(purge);
  clearInterval(nightly);
  rmSync(controlFile, { force: true });
  await app.close();
  handle.close();
  process.exit(0);
}
process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ host: config.host, port: config.port });
writeFileSync(
  controlFile,
  JSON.stringify({ pid: process.pid, port: config.port, token: controlToken }),
  { mode: 0o600 },
);
nightlyTick();
