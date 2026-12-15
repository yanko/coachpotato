#!/usr/bin/env node
/**
 * Dev-container entry point (compose.yaml): install dependencies when they changed, build
 * better-sqlite3 from source when needed, then run `pnpm dev`.
 *
 * "Changed" = the SHA-256 of pnpm-lock.yaml, pnpm-workspace.yaml and every package.json differs
 * from the stamp written after the last successful install (node_modules/.coachpotato-deps). So
 * `docker compose restart api` is enough after pulling a change that adds a dependency.
 * Cross-platform: plain Node.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const stamp = join(root, "node_modules", ".coachpotato-deps");
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function depsHash() {
  const files = ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json"];
  for (const group of ["apps", "packages"]) {
    for (const d of readdirSync(join(root, group), { withFileTypes: true })) {
      if (d.isDirectory() && existsSync(join(root, group, d.name, "package.json")))
        files.push(join(group, d.name, "package.json"));
    }
  }
  const h = createHash("sha256");
  for (const f of files.sort()) h.update(`${f}\n`).update(readFileSync(join(root, f)));
  return h.digest("hex");
}

function run(cmd, args) {
  console.log(`[dev-start] ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`[dev-start] ${cmd} ${args[0] ?? ""} failed (exit ${r.status}); not starting.`);
    process.exit(r.status ?? 1);
  }
}

const want = depsHash();
const have = existsSync(stamp) ? readFileSync(stamp, "utf8").trim() : "";
if (want !== have || process.argv.includes("--install")) {
  console.log(
    have ? "[dev-start] dependencies changed: installing" : "[dev-start] first start: installing",
  );
  const store = process.env.PNPM_STORE_DIR ? ["--store-dir", process.env.PNPM_STORE_DIR] : [];
  run(pnpm, ["install", "--frozen-lockfile", ...store]);
  run(process.execPath, [join(root, "scripts/build-native.mjs"), ...(have ? ["--force"] : [])]);
  writeFileSync(stamp, `${want}\n`);
} else {
  console.log("[dev-start] dependencies unchanged since the last install");
  run(process.execPath, [join(root, "scripts/build-native.mjs")]);
}

const child = spawn(pnpm, ["dev"], { cwd: root, stdio: "inherit" });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 0));
