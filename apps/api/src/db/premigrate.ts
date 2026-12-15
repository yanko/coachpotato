/**
 * Pre-migration safety (SPEC OPS-1): before pending migrations run on an existing database,
 * write a regular Coach Potato backup zip (reason `pre_migrate`) that `coachpotato restore` accepts.
 * Depends only on better-sqlite3 and the files, because the schema is still the old one.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import type Database from "better-sqlite3";
import { strToU8, zipSync } from "fflate";
import { APP_VERSION } from "../version.ts";

export interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}

export const readJournal = (migrationsFolder: string): JournalEntry[] =>
  (
    JSON.parse(readFileSync(join(migrationsFolder, "meta", "_journal.json"), "utf8")) as {
      entries: JournalEntry[];
    }
  ).entries;

/** Journal entries not yet applied (drizzle records each applied migration's `when`). */
export function pendingMigrations(
  sqlite: Database.Database,
  migrationsFolder: string,
): JournalEntry[] {
  const journal = readJournal(migrationsFolder);
  const hasTable = sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
    .get();
  if (!hasTable) return journal;
  const last =
    (
      sqlite.prepare("SELECT max(created_at) AS t FROM __drizzle_migrations").get() as {
        t: number | null;
      }
    ).t ?? 0;
  return journal.filter((e) => e.when > last);
}

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : e.isFile() ? [p] : [];
  });
}

function tryGet<T>(sqlite: Database.Database, sql: string): T | undefined {
  try {
    return sqlite.prepare(sql).get() as T | undefined;
  } catch {
    return undefined;
  }
}

/** Returns the backup's path. The database file's folder is the CONFIG_DIR. */
export function writePreMigrationBackup(sqlite: Database.Database, dbFile: string): string {
  const configDir = dirname(dbFile);
  const dir = join(configDir, "backups");
  mkdirSync(dir, { recursive: true });
  const createdAt = new Date().toISOString();
  const local = Temporal.Instant.from(createdAt)
    .toZonedDateTimeISO("America/Toronto")
    .toPlainDateTime()
    .toString()
    .replace(/[-:]/g, "")
    .replace("T", "-")
    .slice(0, 15);
  const filename = `coachpotato-${local}-pre_migrate.zip`;
  const tmp = join(dir, `.tmp-${randomUUID()}.db`);
  sqlite.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
  const files: Record<string, Uint8Array> = { "coachpotato.db": readFileSync(tmp) };
  rmSync(tmp, { force: true });
  for (const f of walk(join(configDir, "raw"))) {
    files[relative(configDir, f).split(sep).join("/")] = readFileSync(f);
  }
  const instance = tryGet<{ v: string }>(
    sqlite,
    "SELECT value_json AS v FROM settings WHERE key = 'instance.name'",
  );
  const migrations =
    tryGet<{ n: number }>(sqlite, "SELECT count(*) AS n FROM __drizzle_migrations")?.n ?? 0;
  const manifest = {
    format: "coachpotato-backup",
    formatVersion: 1,
    appVersion: APP_VERSION,
    schema: { migrations },
    createdAt,
    createdBy: "system",
    reason: "pre_migrate",
    instanceName: instance ? (JSON.parse(instance.v) as string) : "coachpotato",
    auditHead:
      tryGet<{ hash: string }>(sqlite, "SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1")
        ?.hash ?? null,
    files: Object.fromEntries(
      Object.entries(files).map(([k, v]) => [k, { sha256: sha256(v), size: v.byteLength }]),
    ),
  };
  const zip = zipSync(
    { ...files, "manifest.json": strToU8(JSON.stringify(manifest, null, 2)) },
    { level: 6 },
  );
  const path = join(dir, filename);
  writeFileSync(path, zip);
  writeFileSync(
    `${path}.json`,
    JSON.stringify(
      {
        ...manifest,
        filename: basename(path),
        zip: { sha256: sha256(zip), size: zip.byteLength },
        copiedTo: null,
      },
      null,
      2,
    ),
  );
  return path;
}

export class MigrationError extends Error {
  readonly migration: string;
  readonly backup: string | null;
  constructor(migration: string, cause: unknown, backup: string | null) {
    // drizzle wraps the SQLite error ("Failed to run the query …"); the cause says why.
    const inner =
      cause instanceof Error && cause.cause instanceof Error ? cause.cause.message : null;
    const msg = (inner ?? (cause instanceof Error ? cause.message : String(cause))).replace(
      /\s+/g,
      " ",
    );
    super(
      `Migration ${migration} failed: ${msg}. ${
        backup
          ? `The database is unchanged; to go back explicitly, restore the pre-migration backup: coachpotato restore ${backup}`
          : "No pre-migration backup exists (the database was new or in memory)."
      }`,
    );
    this.migration = migration;
    this.backup = backup;
  }
}
