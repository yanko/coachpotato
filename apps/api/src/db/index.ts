import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import Database from "better-sqlite3";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { MigrationError, pendingMigrations, writePreMigrationBackup } from "./premigrate.ts";
import * as schema from "./schema.ts";

export { MigrationError };

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

export const MIGRATIONS_DIR = resolve(import.meta.dirname, "../../drizzle");

/**
 * Open (or create) the database, set pragmas and apply pending migrations. When an existing
 * database has pending migrations, a `pre_migrate` backup zip is written first; a failing
 * migration throws a MigrationError naming the migration and that backup.
 */
export function openDb(file: string, opts: { migrationsFolder?: string } = {}): Db {
  const folder = opts.migrationsFolder ?? MIGRATIONS_DIR;
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const sqlite = new Database(file);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = drizzle(sqlite, { schema });
  const pending = pendingMigrations(sqlite, folder);
  if (pending.length) {
    const fresh = !sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get();
    const backup = file === ":memory:" || fresh ? null : writePreMigrationBackup(sqlite, file);
    try {
      migrate(db, { migrationsFolder: folder });
    } catch (e) {
      // drizzle runs all pending migrations in one transaction, so a failure leaves none applied.
      const failed =
        pending.find((m) => String((e as Error).message).includes(m.tag)) ?? pending[0];
      sqlite.close();
      throw new MigrationError(failed?.tag ?? "unknown", e, backup);
    }
    if (backup)
      console.log(
        `coachpotato: applied ${pending.length} migration(s) (${pending.map((m) => m.tag).join(", ")}); backup taken first: ${backup}`,
      );
  }
  return db;
}

export { schema };

/**
 * A database whose file can be replaced while the server runs (restore, factory reset).
 * Routes capture `db` once at registration, so `db` is a proxy that always forwards to the
 * currently open database; `reopen` closes it, lets the caller replace the files, then opens
 * (and migrates) the file again.
 */
export interface DbHandle {
  readonly db: Db;
  readonly file: string;
  reopen(replaceFiles: () => void): void;
  close(): void;
}

export function openDbHandle(file: string): DbHandle {
  let current = openDb(file);
  const db = new Proxy({} as Db, {
    get(_t, prop) {
      const v = Reflect.get(current, prop, current);
      return typeof v === "function" ? v.bind(current) : v;
    },
    has: (_t, prop) => Reflect.has(current, prop),
  });
  return {
    db,
    file,
    reopen(replaceFiles) {
      // Fold the WAL into the main file so nothing is left in -wal/-shm, then let go of it.
      current.$client.pragma("wal_checkpoint(TRUNCATE)");
      current.$client.close();
      try {
        replaceFiles();
      } finally {
        current = openDb(file);
      }
    },
    close() {
      current.$client.close();
    },
  };
}
