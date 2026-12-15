#!/usr/bin/env node
/**
 * Append newly generated migrations to apps/api/drizzle/migrations.lock.json (run after
 * `pnpm db:generate`). Existing entries are never changed: if a locked migration's SQL or
 * journal entry differs, this exits with an error, because committed or applied migrations must
 * never be edited (add a new one instead). apps/api/test/migrations.test.ts enforces the same.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "../apps/api/drizzle");
const lockFile = join(dir, "migrations.lock.json");
const journal = JSON.parse(readFileSync(join(dir, "meta/_journal.json"), "utf8")).entries;
const lock = existsSync(lockFile) ? JSON.parse(readFileSync(lockFile, "utf8")) : { migrations: [] };
const sha = (f) =>
  createHash("sha256")
    .update(readFileSync(join(dir, f)))
    .digest("hex");

let added = 0;
for (const e of journal) {
  const entry = { tag: e.tag, when: e.when, sha256: sha(`${e.tag}.sql`) };
  const locked = lock.migrations.find((m) => m.tag === e.tag);
  if (!locked) {
    lock.migrations.push(entry);
    added++;
  } else if (locked.when !== entry.when || locked.sha256 !== entry.sha256) {
    console.error(
      `Migration ${e.tag} changed after it was locked. Never edit a committed or applied migration: restore it and add a new one.`,
    );
    process.exit(1);
  }
}
writeFileSync(
  lockFile,
  `${JSON.stringify({ note: "Append-only. Never edit; see CLAUDE.md (migrations).", ...lock }, null, 2)}\n`,
);
console.log(added ? `Locked ${added} new migration(s).` : "No new migrations.");
