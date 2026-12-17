/**
 * Data safety (SPEC §4.10, OPS-1..4): backup, restore, rebuild from raw, factory reset.
 * Used by the admin routes and the CLI. Every operation is audited; restore, rebuild and reset
 * take an automatic backup first and report its file name.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import Database from "better-sqlite3";
import { asc, eq } from "drizzle-orm";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { type Actor, writeAudit } from "../audit.ts";
import { hashPassword } from "../auth/password.ts";
import type { Db, DbHandle } from "../db/index.ts";
import {
  actualBills,
  importConflicts,
  qualityIssues,
  rawRows,
  readings,
  sensors,
  sessions as sessionsTable,
  settings,
  sourceFiles,
  tariffPrices,
  users,
} from "../db/schema.ts";
import { dbContentHash } from "../dbhash.ts";
import { deriveSensor } from "../ingest/derive.ts";
import { writeParsedRows } from "../ingest/index.ts";
import { parseUpload } from "../ingest/parse.ts";
import { ensureTariffSeeds, getSetting } from "../settings.ts";
import { APP_VERSION } from "../version.ts";

export const BACKUP_FORMAT = "coachpotato-backup";
export const BACKUP_FORMAT_VERSION = 1;
export type BackupReason =
  | "manual"
  | "nightly"
  | "pre_restore"
  | "pre_reset"
  | "pre_rebuild"
  | "pre_migrate"
  | "pre_clear_data"
  | "pre_reset_all"
  | "cli";

export interface OpsContext {
  handle: DbHandle;
  configDir: string;
  /** Optional second location every new backup is copied to (BACKUP_COPY_DIR). */
  backupCopyDir: string | null;
}

export interface AuditCtx {
  actor: Actor;
  ip?: string;
  requestId?: string;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  appVersion: string;
  /** Applied migrations, from drizzle's journal table. */
  schema: { migrations: number };
  createdAt: string;
  createdBy: string;
  reason: BackupReason;
  instanceName: string;
  /** Hash of the newest audit row at backup time. */
  auditHead: string | null;
  files: Record<string, { sha256: string; size: number }>;
}

export interface BackupInfo extends BackupManifest {
  filename: string;
  zip: { sha256: string; size: number };
  copiedTo: string | null;
  /** The second copy failed (the backup itself is fine). */
  copyError?: string | null;
}

/** The last nightly attempt, kept next to the backups so the Backups card can show a failure. */
export interface NightlyRun {
  at: string;
  ok: boolean;
  filename: string | null;
  error: string | null;
  copyError: string | null;
}

export class OpsError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.statusCode = statusCode;
  }
}

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
export const backupsDir = (ctx: Pick<OpsContext, "configDir">) => join(ctx.configDir, "backups");
const rawDir = (ctx: Pick<OpsContext, "configDir">) => join(ctx.configDir, "raw");

const appliedMigrations = (sqlite: Database.Database): number =>
  (sqlite.prepare("SELECT count(*) AS n FROM __drizzle_migrations").get() as { n: number }).n;

const auditHead = (db: Db): string | null =>
  (
    db.$client.prepare("SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1").get() as
      | { hash: string }
      | undefined
  )?.hash ?? null;

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : e.isFile() ? [p] : [];
  });
}

const actorName = (a: Actor) => a.name ?? a.type;
/** Local (America/Toronto) time for file names: what the user sees on the clock. */
const stamp = (iso: string) =>
  Temporal.Instant.from(iso)
    .toZonedDateTimeISO("America/Toronto")
    .toPlainDateTime()
    .toString()
    .replace(/[-:]/g, "")
    .replace("T", "-")
    .slice(0, 15);
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "coachpotato";

/** OPS-1: VACUUM INTO snapshot + raw archive + settings JSON + manifest, as one zip. */
export function createBackup(ctx: OpsContext, reason: BackupReason, audit: AuditCtx): BackupInfo {
  const db = ctx.handle.db;
  const dir = backupsDir(ctx);
  mkdirSync(dir, { recursive: true });
  const createdAt = new Date().toISOString();
  const instanceName = getSetting(db, "instance.name");
  const name = slug(instanceName);
  // The clean-slate backups are named for the option (`…-pre-clear-data.zip`, EFC-11).
  const tag =
    reason === "pre_clear_data" || reason === "pre_reset_all"
      ? reason.replaceAll("_", "-")
      : reason;
  let filename = `coachpotato-${name === "coachpotato" ? "" : `${name}-`}${stamp(createdAt)}-${tag}.zip`;
  if (existsSync(join(dir, filename)))
    filename = filename.replace(".zip", `-${randomUUID().slice(0, 8)}.zip`);

  const tmp = join(dir, `.tmp-${randomUUID()}.db`);
  db.$client.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
  const files: Record<string, Uint8Array> = { "coachpotato.db": readFileSync(tmp) };
  rmSync(tmp, { force: true });
  for (const f of walk(rawDir(ctx))) {
    files[relative(ctx.configDir, f).split(sep).join("/")] = readFileSync(f);
  }
  files["settings.json"] = strToU8(
    JSON.stringify(
      {
        note: "Human-readable copy of the settings; the database in this backup is what restore uses.",
        settings: db.select().from(settings).all(),
        tariffPrices: db.select().from(tariffPrices).all(),
        sensors: db
          .select({
            externalId: sensors.externalId,
            name: sensors.name,
            settings: sensors.settingsJson,
          })
          .from(sensors)
          .all(),
      },
      null,
      2,
    ),
  );

  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    appVersion: APP_VERSION,
    schema: { migrations: appliedMigrations(db.$client) },
    createdAt,
    createdBy: actorName(audit.actor),
    reason,
    instanceName,
    auditHead: auditHead(db),
    files: Object.fromEntries(
      Object.entries(files).map(([k, v]) => [k, { sha256: sha256(v), size: v.byteLength }]),
    ),
  };
  const zip = zipSync(
    { ...files, "manifest.json": strToU8(JSON.stringify(manifest, null, 2)) },
    { level: 6 },
  );
  writeFileSync(join(dir, filename), zip);

  // A second copy that fails (share offline, permissions) doesn't undo the backup: it's
  // recorded, audited and shown on the Backups card.
  let copiedTo: string | null = null;
  let copyError: string | null = null;
  if (ctx.backupCopyDir) {
    try {
      mkdirSync(ctx.backupCopyDir, { recursive: true });
      copyFileSync(join(dir, filename), join(ctx.backupCopyDir, filename));
      copiedTo = join(ctx.backupCopyDir, filename);
    } catch (e) {
      copyError = (e as Error).message;
    }
  }
  const info: BackupInfo = {
    ...manifest,
    filename,
    zip: { sha256: sha256(zip), size: zip.byteLength },
    copiedTo,
    copyError,
  };
  writeFileSync(join(dir, `${filename}.json`), JSON.stringify(info, null, 2));

  writeAudit(db, {
    ...audit,
    action: "backup.create",
    entityType: "backup",
    entityId: filename,
    after: {
      reason,
      size: info.zip.size,
      sha256: info.zip.sha256,
      copiedTo,
      ...(copyError ? { copyError } : {}),
      auditHead: manifest.auditHead,
    },
  });
  if (reason === "nightly") pruneNightly(ctx, getSetting(db, "backup.keep"), audit);
  return info;
}

/**
 * v0.6.1 "Download database (.sqlite)": a consistent copy (VACUUM INTO) of the live database.
 * Without `full`, credentials are blanked in the copy — password hashes, sessions (with their
 * CSRF tokens), invite and reset token hashes — and the copy is vacuumed again so the old
 * values don't linger in its free pages. Audited either way.
 */
export function exportDatabase(
  ctx: OpsContext,
  opts: { full: boolean },
  audit: AuditCtx,
): { filename: string; bytes: Buffer } {
  const db = ctx.handle.db;
  const dir = join(ctx.configDir, "tmp");
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.export-${randomUUID()}.sqlite`);
  try {
    db.$client.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
    if (!opts.full) {
      const copy = new Database(tmp);
      try {
        copy.exec(`
          UPDATE users SET password_hash = '';
          DELETE FROM sessions;
          UPDATE invites SET token_hash = 'redacted-' || id;
          UPDATE password_resets SET token_hash = 'redacted-' || id;
          VACUUM;
        `);
      } finally {
        copy.close();
      }
    }
    const bytes = readFileSync(tmp);
    const name = slug(getSetting(db, "instance.name"));
    const filename = `coachpotato-${name === "coachpotato" ? "" : `${name}-`}${stamp(new Date().toISOString())}${opts.full ? "-full" : ""}.sqlite`;
    writeAudit(db, {
      ...audit,
      action: "database.download",
      entityType: "database",
      entityId: filename,
      after: { copy: opts.full ? "full" : "without credentials", size: bytes.byteLength },
    });
    return { filename, bytes };
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Backups in the backups folder, newest first (the folder is the source of truth). */
export function listBackups(ctx: Pick<OpsContext, "configDir">): BackupInfo[] {
  const dir = backupsDir(ctx);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".zip.json") && existsSync(join(dir, f.slice(0, -5))))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as BackupInfo)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.filename.localeCompare(a.filename));
}

/** A backup file by name; refuses anything that isn't one of ours (no path tricks). */
export function backupPath(ctx: Pick<OpsContext, "configDir">, filename: string): string {
  if (!listBackups(ctx).some((b) => b.filename === filename))
    throw new OpsError("No such backup", 404);
  return join(backupsDir(ctx), filename);
}

function pruneNightly(ctx: OpsContext, keep: number, audit: AuditCtx) {
  const nightly = listBackups(ctx).filter((b) => b.reason === "nightly");
  for (const b of nightly.slice(keep)) {
    rmSync(join(backupsDir(ctx), b.filename), { force: true });
    rmSync(join(backupsDir(ctx), `${b.filename}.json`), { force: true });
    writeAudit(ctx.handle.db, {
      ...audit,
      action: "backup.prune",
      entityType: "backup",
      entityId: b.filename,
      before: { createdAt: b.createdAt, reason: b.reason },
      after: { keep },
    });
  }
}

const nightlyStatusFile = (ctx: Pick<OpsContext, "configDir">) =>
  join(backupsDir(ctx), "nightly-status.json");
const torontoDate = (iso: string) =>
  Temporal.Instant.from(iso).toZonedDateTimeISO("America/Toronto").toPlainDate().toString();

export function lastNightlyRun(ctx: Pick<OpsContext, "configDir">): NightlyRun | null {
  try {
    return JSON.parse(readFileSync(nightlyStatusFile(ctx), "utf8")) as NightlyRun;
  } catch {
    return null;
  }
}

/**
 * OPS-1, called every few minutes: once per local day, at or after `backup.hour`, writes the
 * nightly backup and records the attempt. A failure is retried on the next call and audited
 * once per day (not once per retry). Returns the attempt, or null when none was due.
 */
export function runNightly(
  ctx: OpsContext,
  now: Temporal.ZonedDateTime = Temporal.Now.zonedDateTimeISO("America/Toronto"),
): NightlyRun | null {
  const db = ctx.handle.db;
  if (!getSetting(db, "backup.nightly")) return null;
  if (now.hour < getSetting(db, "backup.hour")) return null;
  const today = now.toPlainDate().toString();
  if (lastNightlyLocalDate(ctx) === today) return null;
  const prev = lastNightlyRun(ctx);
  const at = now.toInstant().toString();
  const actor = { type: "system" as const, name: "scheduler" };
  let run: NightlyRun;
  try {
    const b = createBackup(ctx, "nightly", { actor });
    run = { at, ok: true, filename: b.filename, error: null, copyError: b.copyError ?? null };
  } catch (e) {
    run = { at, ok: false, filename: null, error: (e as Error).message, copyError: null };
    if (!prev || prev.ok || torontoDate(prev.at) !== today)
      writeAudit(db, {
        actor,
        action: "backup.nightly_failed",
        entityType: "backup",
        after: { error: run.error },
      });
  }
  try {
    mkdirSync(backupsDir(ctx), { recursive: true });
    writeFileSync(nightlyStatusFile(ctx), JSON.stringify(run, null, 2));
  } catch {
    // The backups folder itself is unwritable: the audit row and the log say so.
  }
  return run;
}

/** Local date (America/Toronto) of the newest nightly backup, if any. */
export function lastNightlyLocalDate(ctx: Pick<OpsContext, "configDir">): string | null {
  const b = listBackups(ctx).find((x) => x.reason === "nightly");
  return b
    ? Temporal.Instant.from(b.createdAt)
        .toZonedDateTimeISO("America/Toronto")
        .toPlainDate()
        .toString()
    : null;
}

/** OPS-2 step 1: unzip and check the manifest, every checksum and the schema version. */
export function readBackup(bytes: Uint8Array, currentMigrations: number) {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new OpsError("That file isn't a zip archive.");
  }
  const m = entries["manifest.json"];
  if (!m) throw new OpsError("Not a Coach Potato backup: manifest.json is missing.");
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(strFromU8(m));
  } catch {
    throw new OpsError("Not a Coach Potato backup: manifest.json can't be read.");
  }
  if (manifest.format !== BACKUP_FORMAT) throw new OpsError("Not a Coach Potato backup.");
  if (manifest.formatVersion > BACKUP_FORMAT_VERSION)
    throw new OpsError("This backup was made by a newer Coach Potato; update Coach Potato first.");
  for (const [path, f] of Object.entries(manifest.files)) {
    const b = entries[path];
    if (!b) throw new OpsError(`The backup is incomplete: ${path} is missing.`);
    if (sha256(b) !== f.sha256)
      throw new OpsError(`Checksum mismatch for ${path}: the backup is damaged.`);
  }
  if (!manifest.files["coachpotato.db"]) throw new OpsError("The backup has no database.");
  if (manifest.schema.migrations > currentMigrations)
    throw new OpsError(
      "This backup's database is newer than this Coach Potato; update Coach Potato first.",
    );
  return { manifest, entries };
}

/** OPS-2: validate → auto-backup the current state → replace database and archive → migrate. */
export function restoreBackup(
  ctx: OpsContext,
  bytes: Uint8Array,
  audit: AuditCtx,
  sourceName: string,
) {
  const current = appliedMigrations(ctx.handle.db.$client);
  const { manifest, entries } = readBackup(bytes, current);

  // Stage everything next to the live files first, so the swap itself is quick.
  const stage = join(ctx.configDir, `.restore-${randomUUID()}`);
  mkdirSync(stage, { recursive: true });
  try {
    const stagedDb = join(stage, "coachpotato.db");
    writeFileSync(stagedDb, entries["coachpotato.db"] as Uint8Array);
    const check = new Database(stagedDb, { readonly: true });
    try {
      const ok = check.pragma("integrity_check", { simple: true });
      if (ok !== "ok")
        throw new OpsError("The database in the backup fails SQLite's integrity check.");
      appliedMigrations(check);
    } catch (e) {
      if (e instanceof OpsError) throw e;
      throw new OpsError("The database in the backup can't be opened.");
    } finally {
      check.close();
    }
    for (const [path, b] of Object.entries(entries)) {
      if (!path.startsWith("raw/") || path.includes("..")) continue;
      mkdirSync(dirname(join(stage, path)), { recursive: true });
      writeFileSync(join(stage, path), b);
    }

    const safety = createBackup(ctx, "pre_restore", audit);
    ctx.handle.reopen(() => {
      for (const ext of ["", "-wal", "-shm"]) rmSync(`${ctx.handle.file}${ext}`, { force: true });
      renameSync(stagedDb, ctx.handle.file);
      rmSync(rawDir(ctx), { recursive: true, force: true });
      if (existsSync(join(stage, "raw"))) renameSync(join(stage, "raw"), rawDir(ctx));
    });
    ensureTariffSeeds(ctx.handle.db);
    writeAudit(ctx.handle.db, {
      ...audit,
      action: "backup.restore",
      entityType: "backup",
      entityId: sourceName,
      after: {
        backupCreatedAt: manifest.createdAt,
        backupAppVersion: manifest.appVersion,
        backupAuditHead: manifest.auditHead,
        migrationsBefore: manifest.schema.migrations,
        safetyBackup: safety.filename,
      },
    });
    return { restored: manifest, safetyBackup: safety.filename };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/**
 * OPS-3: wipe the derived tables and raw rows, re-read every archived file (checked against
 * its SHA-256) in the original import order, and derive again. Overrides, sensors and
 * settings stay. The same files give the same DB content hash.
 */
export async function rebuildFromRaw(ctx: OpsContext, audit: AuditCtx) {
  const db = ctx.handle.db;
  const files = db.select().from(sourceFiles).orderBy(asc(sourceFiles.importOrder)).all();
  const sensorIds = new Map(
    db
      .select()
      .from(sensors)
      .all()
      .map((s) => [s.externalId, s.id]),
  );
  const parsed: { file: (typeof files)[number]; up: Awaited<ReturnType<typeof parseUpload>> }[] =
    [];
  for (const f of files) {
    const p = join(ctx.configDir, f.archivePath);
    if (!existsSync(p))
      throw new OpsError(`Archived file missing: ${f.filename} (${f.archivePath})`);
    const bytes = readFileSync(p);
    if (sha256(bytes) !== f.sha256)
      throw new OpsError(`Archived file changed on disk: ${f.filename}`);
    const ids = JSON.parse(f.sensorIdsJson) as string[];
    const up = await parseUpload(bytes, f.kind === "xlsx" ? { sensor: ids[0] } : {});
    for (const r of up.rows)
      if (!sensorIds.has(r.sensorExternalId))
        throw new OpsError(
          `${f.filename} names sensor ${r.sensorExternalId}, which no longer exists`,
        );
    parsed.push({ file: f, up });
  }

  const safety = createBackup(ctx, "pre_rebuild", audit);
  const hashBefore = dbContentHash(db);
  const started = Date.now();
  let rows = 0;
  db.transaction((tx) => {
    tx.delete(importConflicts).run();
    tx.delete(qualityIssues).run();
    tx.delete(readings).run();
    tx.delete(rawRows).run();
    tx.delete(actualBills).run();
    const touched = new Set<string>();
    for (const { file, up } of parsed) {
      rows += writeParsedRows(db, file.id, up, sensorIds);
      for (const r of up.rows)
        touched.add(`${sensorIds.get(r.sensorExternalId)}|${up.granularity}`);
    }
    for (const k of [...touched].sort()) {
      const [sid, g] = k.split("|") as [string, "hour" | "day" | "month"];
      deriveSensor(db, Number(sid), g);
    }
  });
  const hashAfter = dbContentHash(db);
  const result = {
    files: files.length,
    rows,
    ms: Date.now() - started,
    hashBefore,
    hashAfter,
    unchanged: hashBefore === hashAfter,
    safetyBackup: safety.filename,
  };
  writeAudit(db, { ...audit, action: "data.rebuild", entityType: "database", after: result });
  return result;
}

/** OPS-4: type the instance name; auto-backup; wipe everything incl. users → first-run wizard. */
export function factoryReset(ctx: OpsContext, confirm: string, audit: AuditCtx) {
  const name = getSetting(ctx.handle.db, "instance.name");
  if (confirm.trim() !== name) throw new OpsError(`Type the instance name (“${name}”) to confirm.`);
  const safety = createBackup(ctx, "pre_reset", audit);
  writeAudit(ctx.handle.db, {
    ...audit,
    action: "system.factory_reset",
    entityType: "database",
    after: { safetyBackup: safety.filename },
  });
  ctx.handle.reopen(() => {
    for (const ext of ["", "-wal", "-shm"]) rmSync(`${ctx.handle.file}${ext}`, { force: true });
    rmSync(rawDir(ctx), { recursive: true, force: true });
  });
  ensureTariffSeeds(ctx.handle.db);
  // The new database starts its own audit chain; its first row points at the backup.
  writeAudit(ctx.handle.db, {
    ...audit,
    action: "system.factory_reset",
    entityType: "database",
    after: { safetyBackup: safety.filename, note: "Fresh database after factory reset" },
  });
  return { safetyBackup: safety.filename };
}

/** OPS-5 `reset-admin-password`: a new random password, unlocks the account, ends its sessions. */
export async function resetAdminPassword(
  ctx: OpsContext,
  username: string | undefined,
  audit: AuditCtx,
) {
  const db = ctx.handle.db;
  const admins = db
    .select()
    .from(users)
    .where(eq(users.role, "admin"))
    .orderBy(asc(users.id))
    .all();
  const u = username ? admins.find((a) => a.username === username) : admins[0];
  if (!u)
    throw new OpsError(
      username
        ? `No admin called ${username}`
        : "There is no admin yet: open the app to run setup.",
      404,
    );
  const password = randomBytes(15).toString("base64url"); // 20 characters
  const hash = await hashPassword(password);
  db.transaction((tx) => {
    tx.update(users)
      .set({ passwordHash: hash, failedLogins: 0, lockedUntil: null })
      .where(eq(users.id, u.id))
      .run();
    tx.delete(sessionsTable).where(eq(sessionsTable.userId, u.id)).run();
  });
  writeAudit(db, {
    ...audit,
    action: "auth.reset_admin_password",
    entityType: "user",
    entityId: u.id,
    after: { username: u.username, sessionsEnded: true },
  });
  return { username: u.username, password };
}

export interface MaintenanceInfo {
  instanceName: string;
  appVersion: string;
  migrations: number;
  databaseBytes: number;
  rawFiles: number;
  rawBytes: number;
  backupsDir: string;
  backupCopyDir: string | null;
  nightly: {
    enabled: boolean;
    hour: number;
    keep: number;
    lastLocalDate: string | null;
    lastRun: NightlyRun | null;
  };
}

export function maintenanceInfo(ctx: OpsContext): MaintenanceInfo {
  const db = ctx.handle.db;
  const raw = walk(rawDir(ctx));
  const size = (p: string) => (existsSync(p) ? statSync(p).size : 0);
  return {
    instanceName: getSetting(db, "instance.name"),
    appVersion: APP_VERSION,
    migrations: appliedMigrations(db.$client),
    databaseBytes: size(ctx.handle.file) + size(`${ctx.handle.file}-wal`),
    rawFiles: raw.length,
    rawBytes: raw.reduce((s, f) => s + size(f), 0),
    backupsDir: backupsDir(ctx),
    backupCopyDir: ctx.backupCopyDir,
    nightly: {
      enabled: getSetting(db, "backup.nightly"),
      hour: getSetting(db, "backup.hour"),
      keep: getSetting(db, "backup.keep"),
      lastLocalDate: lastNightlyLocalDate(ctx),
      lastRun: lastNightlyRun(ctx),
    },
  };
}
