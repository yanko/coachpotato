/**
 * `coachpotato` CLI (SPEC OPS-5): backup | restore <file> | rebuild | reset-admin-password [user]
 * | factory-reset --confirm <instance name>.
 *
 * With the server running (CONFIG_DIR/control.json names a live PID), the command goes to the
 * server over loopback with the token from that file, so the open database is never touched
 * twice. Otherwise the CLI opens the database itself. Exit code 0 = done, 1 = refused/failed.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.ts";
import { openDbHandle } from "./db/index.ts";
import {
  createBackup,
  factoryReset,
  type OpsContext,
  OpsError,
  rebuildFromRaw,
  resetAdminPassword,
  restoreBackup,
} from "./ops/index.ts";
import { ensureTariffSeeds } from "./settings.ts";

const USAGE = `Usage: coachpotato <command>

  backup                          Write a backup zip to CONFIG_DIR/backups
  restore <file.zip>              Restore a backup (takes a safety backup first)
  rebuild                         Re-derive everything from the raw archive
  reset-admin-password [user]     Print a new random password for an admin
  factory-reset --confirm <name>  Wipe everything (safety backup first); <name> = instance name

CONFIG_DIR is ${loadConfig().configDir}`;

type Command = "backup" | "restore" | "rebuild" | "reset-admin-password" | "factory-reset";
const COMMANDS = new Set<Command>([
  "backup",
  "restore",
  "rebuild",
  "reset-admin-password",
  "factory-reset",
]);

interface Control {
  pid: number;
  port: number;
  token: string;
}

function liveServer(configDir: string): Control | null {
  const f = join(configDir, "control.json");
  if (!existsSync(f)) return null;
  const c = JSON.parse(readFileSync(f, "utf8")) as Control;
  try {
    process.kill(c.pid, 0);
    return c;
  } catch {
    return null; // stale file from a crashed server
  }
}

async function viaServer(c: Control, command: Command, body: Record<string, string>) {
  const res = await fetch(`http://127.0.0.1:${c.port}/api/control/${command}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-coachpotato-control": c.token },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) throw new OpsError(String(json.error ?? `HTTP ${res.status}`), res.status);
  return json;
}

async function direct(command: Command, body: Record<string, string>) {
  const config = loadConfig();
  const handle = openDbHandle(join(config.configDir, "coachpotato.db"));
  ensureTariffSeeds(handle.db);
  const ctx: OpsContext = {
    handle,
    configDir: config.configDir,
    backupCopyDir: config.backupCopyDir,
  };
  const a = { actor: { type: "system" as const, name: "cli" } };
  try {
    switch (command) {
      case "backup":
        return createBackup(ctx, "cli", a);
      case "restore":
        return restoreBackup(ctx, readFileSync(body.file as string), a, `cli:${body.file}`);
      case "rebuild":
        return await rebuildFromRaw(ctx, a);
      case "factory-reset":
        return factoryReset(ctx, body.confirm ?? "", a);
      case "reset-admin-password":
        return await resetAdminPassword(ctx, body.username, a);
    }
  } finally {
    handle.close();
  }
}

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { confirm: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  const [cmd, arg] = positionals;
  if (values.help || !cmd || !COMMANDS.has(cmd as Command)) {
    console.log(USAGE);
    return values.help ? 0 : 1;
  }
  const command = cmd as Command;
  const body: Record<string, string> = {};
  if (command === "restore") {
    if (!arg) throw new OpsError("restore needs a backup file");
    body.file = resolve(arg);
  }
  if (command === "reset-admin-password" && arg) body.username = arg;
  if (command === "factory-reset") body.confirm = values.confirm ?? "";

  const server = liveServer(loadConfig().configDir);
  const result = server ? await viaServer(server, command, body) : await direct(command, body);
  console.error(
    server
      ? `(via the running server, pid ${server.pid})`
      : "(server not running; worked on the files directly)",
  );
  if (command === "reset-admin-password") {
    const r = result as { username: string; password: string };
    console.log(`New password for ${r.username}: ${r.password}`);
    console.log("Sign in with it, then change it under Account. Other sessions were signed out.");
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(`coachpotato: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
