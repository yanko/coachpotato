/** Migrations are append-only (CLAUDE.md), and a failing one names itself and its backup. */
import { createHash } from "node:crypto";
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { verifyAudit, writeAudit } from "../src/audit.ts";
import { MIGRATIONS_DIR, MigrationError, openDb } from "../src/db/index.ts";
import { readJournal } from "../src/db/premigrate.ts";
import { tempDir } from "./helpers.ts";

const lock = JSON.parse(readFileSync(join(MIGRATIONS_DIR, "migrations.lock.json"), "utf8")) as {
  migrations: { tag: string; when: number; sha256: string }[];
};
const sha = (f: string) =>
  createHash("sha256")
    .update(readFileSync(join(MIGRATIONS_DIR, f)))
    .digest("hex");

describe("migration lock (append-only)", () => {
  it("every locked migration is unchanged", () => {
    const journal = readJournal(MIGRATIONS_DIR);
    for (const m of lock.migrations) {
      expect(sha(`${m.tag}.sql`), `${m.tag}.sql was edited: add a new migration instead`).toBe(
        m.sha256,
      );
      expect(journal.find((e) => e.tag === m.tag)?.when, `${m.tag} journal entry changed`).toBe(
        m.when,
      );
    }
  });

  it("every migration file is locked (run `pnpm db:lock` after `pnpm db:generate`)", () => {
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"));
    expect(files.map((f) => f.replace(/\.sql$/, "")).sort()).toEqual(
      lock.migrations.map((m) => m.tag).sort(),
    );
    expect(readJournal(MIGRATIONS_DIR).map((e) => e.tag)).toEqual(
      lock.migrations.map((m) => m.tag),
    );
  });
});

/** A copy of the real migrations plus one extra (optionally broken) migration. */
function migrationsWithExtra(sql: string) {
  const dir = join(tempDir(), "drizzle");
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  const journalFile = join(dir, "meta", "_journal.json");
  const j = JSON.parse(readFileSync(journalFile, "utf8"));
  const last = j.entries.at(-1);
  j.entries.push({ ...last, idx: last.idx + 1, tag: "9999_test_extra", when: last.when + 1 });
  writeFileSync(journalFile, JSON.stringify(j));
  writeFileSync(join(dir, "9999_test_extra.sql"), sql);
  return dir;
}

describe("pre-migration backup", () => {
  it("no backup for a new database or when nothing is pending", () => {
    const dir = tempDir();
    const file = join(dir, "coachpotato.db");
    openDb(file).$client.close();
    openDb(file).$client.close();
    expect(existsSync(join(dir, "backups"))).toBe(false);
  });

  it("pending migrations on an existing DB → pre_migrate zip first, then migrate", () => {
    const dir = tempDir();
    const file = join(dir, "coachpotato.db");
    openDb(file).$client.close();
    const db = openDb(file, {
      migrationsFolder: migrationsWithExtra("CREATE TABLE extra_t (x integer);"),
    });
    expect(
      db.$client.prepare("SELECT name FROM sqlite_master WHERE name = 'extra_t'").get(),
    ).toBeTruthy();
    db.$client.close();
    const zips = readdirSync(join(dir, "backups")).filter((f) => f.endsWith("-pre_migrate.zip"));
    expect(zips).toHaveLength(1);
    const z = unzipSync(readFileSync(join(dir, "backups", zips[0] as string)));
    const manifest = JSON.parse(new TextDecoder().decode(z["manifest.json"]));
    expect(manifest).toMatchObject({
      reason: "pre_migrate",
      schema: { migrations: lock.migrations.length },
    });
    // The snapshot is the old schema: no extra_t.
    const snap = join(dir, "snap.db");
    writeFileSync(snap, z["coachpotato.db"] as Uint8Array);
    const s = new Database(snap, { readonly: true });
    expect(
      s.prepare("SELECT name FROM sqlite_master WHERE name = 'extra_t'").get(),
    ).toBeUndefined();
    s.close();
  });

  it("a failing migration throws one clear line naming it and the backup; nothing applied", () => {
    const dir = tempDir();
    const file = join(dir, "coachpotato.db");
    openDb(file).$client.close();
    const folder = migrationsWithExtra("CREATE TABLE reading_overrides (x integer);");
    let err: unknown;
    try {
      openDb(file, { migrationsFolder: folder });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(MigrationError);
    const m = (err as MigrationError).message;
    expect(m).toMatch(
      /^Migration 9999_test_extra failed: .*already exists.*coachpotato restore .*-pre_migrate\.zip$/,
    );
    expect(m.includes("\n")).toBe(false);
    // Still at the committed migrations; the app opens normally without the broken one.
    const db = openDb(file);
    expect(
      (db.$client.prepare("SELECT count(*) AS n FROM __drizzle_migrations").get() as { n: number })
        .n,
    ).toBe(lock.migrations.length);
    db.$client.close();
  });
});

/** The migrations as a release shipped them: the journal cut at `lastTag`. */
function migrationsUpTo(lastTag: string) {
  const dir = join(tempDir(), "drizzle");
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  const journalFile = join(dir, "meta", "_journal.json");
  const j = JSON.parse(readFileSync(journalFile, "utf8"));
  const cut = j.entries.findIndex((e: { tag: string }) => e.tag === lastTag);
  j.entries = j.entries.slice(0, cut + 1);
  writeFileSync(journalFile, JSON.stringify(j));
  return dir;
}

describe("AUTH-3 migration 0004 on a v0.1.x database", () => {
  it("backs up first, only adds tables, and keeps every row", () => {
    const dir = tempDir();
    const file = join(dir, "coachpotato.db");
    const old = openDb(file, { migrationsFolder: migrationsUpTo("0003_green_button_bills") });
    const now = new Date().toISOString();
    old.$client
      .prepare(
        "INSERT INTO users (username, password_hash, role, created_at) VALUES ('admin', 'x', 'admin', ?)",
      )
      .run(now);
    old.$client
      .prepare(
        "INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, expires_at, last_seen_at) VALUES ('h', 1, 'c', ?, '2999-01-01', ?)",
      )
      .run(now, now);
    writeAudit(old, { actor: { type: "system", name: "test" }, action: "test.before" });
    const schemaOf = (d: Database.Database) =>
      Object.fromEntries(
        (
          d
            .prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name")
            .all() as { name: string; sql: string }[]
        ).map((r) => [r.name, r.sql]),
      );
    const before = schemaOf(old.$client);
    old.$client.close();

    const db = openDb(file);
    const after = schemaOf(db.$client);
    // Backward-compatible: every existing table, index and trigger is unchanged.
    for (const [name, sql] of Object.entries(before)) expect(after[name], name).toBe(sql);
    expect(
      Object.keys(after)
        .filter((n) => !(n in before))
        .sort(),
    ).toEqual([
      "invites",
      "invites_token_hash_unique",
      "invites_username_idx",
      "password_resets",
      "password_resets_token_hash_unique",
      "password_resets_user_idx",
      // Migrations 0005 (v0.6.0, rate sources), 0006 and 0007 (v0.7.0, statements) run too.
      "rate_sources",
      "rate_template_versions",
      "rate_template_versions_source_idx",
      "statements",
      "statements_issue_complete",
      "statements_issued_no_delete",
      "statements_issued_no_mutate",
      "statements_number_idx",
      "statements_period_idx",
      "statements_status_forward",
      "statements_status_idx",
      "statements_void_fixed",
    ]);
    expect(db.$client.prepare("SELECT username, role FROM users").all()).toEqual([
      { username: "admin", role: "admin" },
    ]);
    expect(db.$client.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 1 });
    expect(verifyAudit(db).ok).toBe(true);
    db.$client.close();

    const zips = readdirSync(join(dir, "backups")).filter((f) => f.endsWith("-pre_migrate.zip"));
    expect(zips).toHaveLength(1);
  });
});
