#!/usr/bin/env node
/**
 * Compile better-sqlite3 from source for this machine (SPEC D2, OPS-6).
 *
 * better-sqlite3 13 ships prebuilt binaries inside its npm package (prebuilds/<os>-<arch>.node),
 * so `npm_config_build_from_source` has no effect. `node-gyp rebuild --force_build=1` writes
 * build/Release/better_sqlite3.node, which the package's loader prefers over prebuilds/.
 * With --strip-prebuilds the bundled binaries are deleted afterwards, so nothing can fall back to
 * a binary we didn't compile (the release image uses this).
 *
 * Usage: node scripts/build-native.mjs [--force] [--strip-prebuilds]
 * Cross-platform: uses npm's bundled node-gyp and the running Node's headers when present.
 */
import { spawnSync } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const require = createRequire(join(root, "apps/api/package.json"));
const pkgDir = dirname(require.resolve("better-sqlite3/package.json"));
const built = join(pkgDir, "build/Release/better_sqlite3.node");

if (existsSync(built) && !args.has("--force")) {
  console.log(`better-sqlite3 already built from source: ${built}`);
} else {
  const prefix = dirname(dirname(process.execPath));
  const candidates = [
    join(prefix, "lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js"),
    join(dirname(process.execPath), "node_modules/npm/node_modules/node-gyp/bin/node-gyp.js"),
  ];
  const gyp = candidates.find((p) => existsSync(p));
  if (!gyp) {
    console.error(
      `node-gyp not found (it ships with npm). Looked in:\n  ${candidates.join("\n  ")}`,
    );
    process.exit(1);
  }
  const gypArgs = [gyp, "rebuild", "--release", "--force_build=1"];
  // Use the local headers instead of downloading them when Node was installed with them.
  if (existsSync(join(prefix, "include/node/node.h"))) gypArgs.push(`--nodedir=${prefix}`);
  console.log(`Compiling better-sqlite3 in ${pkgDir} …`);
  const r = spawnSync(process.execPath, gypArgs, { cwd: pkgDir, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

if (args.has("--strip-prebuilds")) {
  rmSync(join(pkgDir, "prebuilds"), { recursive: true, force: true });
  console.log("Removed bundled prebuilds/");
}

// Prove the compiled binary is the one that loads.
const Database = require("better-sqlite3");
const db = new Database(":memory:");
const { v } = db.prepare("select sqlite_version() as v").get();
db.close();
console.log(`OK: SQLite ${v} via ${built} (${statSync(built).size} bytes)`);
