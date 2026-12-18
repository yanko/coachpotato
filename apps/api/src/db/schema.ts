/**
 * SQLite schema (SPEC §5, Phase 2 subset). Timestamps are ISO-8601 UTC strings.
 * Refinement vs SPEC §5: readings are unique per (sensor, granularity, period_key), where
 * period_key is the device-local text for Efergy/xlsx (the device clock is the identity) and the
 * UTC instant for Green Button. `source` records which kind of file supplied the winning value.
 */
import {
  blob,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

/** Accounts that sign in (AUTH-1..3). Roles: admin, editor, viewer. */
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Sign-in name. */
  username: text("username").notNull().unique(),
  /** Password hash (argon2id, PHC string); blanked in the "without credentials" database download. */
  passwordHash: text("password_hash").notNull(),
  /** What the user may do. */
  role: text("role", { enum: ["admin", "editor", "viewer"] }).notNull(),
  createdAt: text("created_at").notNull(),
  /** Set when an admin disables the account; null when active. */
  disabledAt: text("disabled_at"),
  /** Failed sign-ins in a row; reset on success. */
  failedLogins: integer("failed_logins").notNull().default(0),
  /** Sign-in locked until this time after too many failures. */
  lockedUntil: text("locked_until"),
});

/** AUTH-3: one-time invite links. Only the token's SHA-256 is stored. */
export const invites = sqliteTable(
  "invites",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** SHA-256 of the invite link's token. */
    tokenHash: text("token_hash").notNull().unique(),
    /** Name the invited user will get. */
    username: text("username").notNull(),
    /** Role the invited user will get. */
    role: text("role", { enum: ["admin", "editor", "viewer"] }).notNull(),
    /** Admin who created it. */
    createdBy: integer("created_by").references(() => users.id),
    createdAt: text("created_at").notNull(),
    /** The link stops working after this. */
    expiresAt: text("expires_at").notNull(),
    /** When the invite was accepted. */
    usedAt: text("used_at"),
    /** The account it created. */
    usedBy: integer("used_by").references(() => users.id),
    /** When an admin revoked it. */
    revokedAt: text("revoked_at"),
  },
  (t) => [index("invites_username_idx").on(t.username)],
);

/** AUTH-3: admin-issued one-time password-reset links. Only the token's SHA-256 is stored. */
export const passwordResets = sqliteTable(
  "password_resets",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** SHA-256 of the reset link's token. */
    tokenHash: text("token_hash").notNull().unique(),
    /** Whose password it resets. */
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    /** Admin who created it. */
    createdBy: integer("created_by").references(() => users.id),
    createdAt: text("created_at").notNull(),
    /** The link stops working after this. */
    expiresAt: text("expires_at").notNull(),
    /** When the password was reset with it. */
    usedAt: text("used_at"),
    /** When an admin revoked it. */
    revokedAt: text("revoked_at"),
  },
  (t) => [index("password_resets_user_idx").on(t.userId)],
);

/** Signed-in sessions. Only a hash of the cookie is stored. */
export const sessions = sqliteTable(
  "sessions",
  {
    /** sha256 of the cookie token; the token itself is never stored. */
    idHash: text("id_hash").primaryKey(),
    /** Who is signed in. */
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Token the browser sends with every change (CSRF protection). */
    csrfToken: text("csrf_token").notNull(),
    createdAt: text("created_at").notNull(),
    /** The session ends after this. */
    expiresAt: text("expires_at").notNull(),
    /** Last request with this session. */
    lastSeenAt: text("last_seen_at").notNull(),
    /** Client address at sign-in. */
    ip: text("ip"),
    /** Browser at sign-in. */
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/** Each device in the data: an Efergy clamp (`ct`) or the Hydro One meter (`meter`), with its clock and calibration settings. */
export const sensors = sqliteTable("sensors", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** The device's own id (Efergy sensor id, or the meter's). */
  externalId: text("external_id").notNull().unique(),
  /** `ct` = an Efergy clamp, `meter` = the utility meter. */
  kind: text("kind", { enum: ["ct", "meter"] }).notNull(),
  /** Display name. */
  name: text("name").notNull(),
  /** `SensorSettings` (packages/schema), JSON. */
  settingsJson: text("settings_json").notNull(),
  createdAt: text("created_at").notNull(),
});

/** Every imported file, one row each; the file itself is archived under CONFIG_DIR. Re-importing the same bytes is a no-op (sha256). */
export const sourceFiles = sqliteTable("source_files", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** SHA-256 of the file's bytes. */
  sha256: text("sha256").notNull().unique(),
  /** Name as uploaded or dropped in the inbox. */
  filename: text("filename").notNull(),
  /** Format: Efergy CSV, Excel workbook or Green Button XML. */
  kind: text("kind", { enum: ["efergy_csv", "xlsx", "espi_xml"] }).notNull(),
  /** Period length of its rows. */
  granularity: text("granularity", { enum: ["hour", "day", "month"] }).notNull(),
  /** External ids of the sensors in the file (JSON array). */
  sensorIdsJson: text("sensor_ids_json").notNull(),
  /** First period in the file. */
  rangeStart: text("range_start").notNull(),
  /** Last period in the file. */
  rangeEnd: text("range_end").notNull(),
  /** Data rows in the file. */
  rowCount: integer("row_count").notNull(),
  /** Import statistics: what the file added or changed (JSON). */
  statsJson: text("stats_json").notNull(),
  /** Relative to CONFIG_DIR. */
  archivePath: text("archive_path").notNull(),
  /** Import sequence; a later file wins a tie between non-dropout values. */
  importOrder: integer("import_order").notNull().unique(),
  /** When it was imported. */
  importedAt: text("imported_at").notNull(),
  /** Who imported it: a username, or `inbox` for the inbox watcher. */
  importedBy: text("imported_by").notNull(),
});

/** Every row exactly as imported, duplicates included. Immutable; the source for rebuilds. */
export const rawRows = sqliteTable(
  "raw_rows",
  {
    /** The file it came from. */
    sourceFileId: integer("source_file_id")
      .notNull()
      .references(() => sourceFiles.id),
    /** Line (or entry) number in the file. */
    lineNo: integer("line_no").notNull(),
    /** Sensor the value belongs to. */
    sensorId: integer("sensor_id")
      .notNull()
      .references(() => sensors.id),
    /** Period length. */
    granularity: text("granularity", { enum: ["hour", "day", "month"] }).notNull(),
    /** The period as the file gives it (device time for Efergy files). */
    periodKey: text("period_key").notNull(),
    /** Energy in the period, kWh, as in the file. */
    kwh: real("kwh").notNull(),
    /** Green Button extras as given in the file: {c: cost CAD, t: tou code, q: quality}. */
    extraJson: text("extra_json"),
  },
  (t) => [
    primaryKey({ columns: [t.sourceFileId, t.lineNo, t.sensorId] }),
    index("raw_rows_lookup_idx").on(t.sourceFileId, t.sensorId, t.granularity, t.periodKey),
  ],
);

/** The derived reading per sensor and period: the winning raw value after conflicts, with its data-quality class. Rebuilt from raw_rows. */
export const readings = sqliteTable(
  "readings",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** Sensor. */
    sensorId: integer("sensor_id")
      .notNull()
      .references(() => sensors.id),
    /** Period length. */
    granularity: text("granularity", { enum: ["hour", "day", "month"] }).notNull(),
    /** The period as the file names it: Efergy device time `YYYY-MM-DD HH:MM` (hours), `YYYY-MM-DD` (days), `YYYY-MM` (months). */
    periodKey: text("period_key").notNull(),
    /** Start of the period in UTC, using the sensor's clock setting. */
    periodStartUtc: text("period_start_utc").notNull(),
    /** Energy in the period, kWh (the raw layer; overrides apply on read). */
    kwh: real("kwh").notNull(),
    /** Where the value came from. */
    source: text("source", { enum: ["efergy", "xlsx", "hydro_one_meter"] }).notNull(),
    /** The file whose value won. */
    sourceFileId: integer("source_file_id")
      .notNull()
      .references(() => sourceFiles.id),
    /** Data-quality class of the hour: ok, gap, dropout, suspect_edge, outlier, flatline, dst_ambiguous or estimated. */
    quality: text("quality"),
    /** Whether totals count the hour (dropouts and some suspect hours are left out). */
    included: integer("included", { mode: "boolean" }),
    /** Why the hour has its quality class. */
    note: text("note"),
    /** Utility's energy cost for the hour (Green Button), CAD. */
    costCad: real("cost_cad"),
    /** Utility's TOU code for the hour (Green Button): 1 on, 2 mid, 3 off. */
    touCode: integer("tou_code"),
  },
  (t) => [uniqueIndex("readings_key_idx").on(t.sensorId, t.granularity, t.periodKey)],
);

/**
 * Utility bills from Green Button UsageSummary entries, one row per file and bill period (raw,
 * like raw_rows). Readers take the newest import per (sensor, period_start).
 */
export const actualBills = sqliteTable(
  "actual_bills",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** The Green Button file it came from. */
    sourceFileId: integer("source_file_id")
      .notNull()
      .references(() => sourceFiles.id),
    /** The meter. */
    sensorId: integer("sensor_id")
      .notNull()
      .references(() => sensors.id),
    /** First day of the bill period. */
    periodStart: text("period_start").notNull(),
    /** Last day of the bill period. */
    periodEnd: text("period_end").notNull(),
    /** Days in the bill period. */
    days: integer("days").notNull(),
    /** Date on the bill. */
    billDate: text("bill_date"),
    /** Payment due date. */
    dueDate: text("due_date"),
    /** Billed kWh. */
    kwh: real("kwh"),
    /** Total charges, CAD. */
    totalCad: real("total_cad"),
    /** Amount due, CAD (differs from the total on equal billing). */
    amountDueCad: real("amount_due_cad"),
    /** The account is on equal monthly billing. */
    equalBilling: integer("equal_billing", { mode: "boolean" }).notNull(),
    /** Normalised charges (energy by period, delivery, regulatory, rebate, HST…), CAD (JSON). */
    componentsJson: text("components_json").notNull(),
    /** Every line of the bill as given (JSON). */
    linesJson: text("lines_json").notNull(),
    /** Green Button reading quality code for the summary. */
    quality: integer("quality"),
  },
  (t) => [
    uniqueIndex("actual_bills_file_period_idx").on(t.sourceFileId, t.sensorId, t.periodStart),
    index("actual_bills_period_idx").on(t.sensorId, t.periodStart),
  ],
);

/**
 * Cross-file disagreements for the same reading. Regenerated on every derive, so it always
 * describes the current raw data; `kept` is the value in `readings`.
 */
export const importConflicts = sqliteTable(
  "import_conflicts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** Sensor. */
    sensorId: integer("sensor_id")
      .notNull()
      .references(() => sensors.id),
    /** Period length. */
    granularity: text("granularity", { enum: ["hour", "day", "month"] }).notNull(),
    /** The period the files disagree on. */
    periodKey: text("period_key").notNull(),
    /** The value kept in `readings`. */
    keptKwh: real("kept_kwh").notNull(),
    /** File of the kept value. */
    keptSourceFileId: integer("kept_source_file_id")
      .notNull()
      .references(() => sourceFiles.id),
    /** The value not kept. */
    otherKwh: real("other_kwh").notNull(),
    /** File of the value not kept. */
    otherSourceFileId: integer("other_source_file_id")
      .notNull()
      .references(() => sourceFiles.id),
    /** Why the kept value won: the other was a dropout, or the kept file is newer. */
    reason: text("reason", { enum: ["non_dropout", "newer_export"] }).notNull(),
  },
  (t) => [index("import_conflicts_sensor_idx").on(t.sensorId, t.granularity, t.periodKey)],
);

/** Data-quality findings per sensor (gaps, dropouts, outliers…), regenerated with the readings. */
export const qualityIssues = sqliteTable(
  "quality_issues",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** Sensor. */
    sensorId: integer("sensor_id")
      .notNull()
      .references(() => sensors.id),
    /** Kind of finding (gap, dropout, outlier, flatline…). */
    kind: text("kind").notNull(),
    /** First affected hour. */
    start: text("start").notNull(),
    /** Last affected hour. */
    end: text("end").notNull(),
    /** Hours affected. */
    hours: integer("hours").notNull(),
    /** kWh in the affected hours. */
    kwhAffected: real("kwh_affected").notNull(),
    /** Whether those hours are left out of totals. */
    excluded: integer("excluded", { mode: "boolean" }).notNull(),
    /** Plain-words detail. */
    detail: text("detail"),
  },
  (t) => [index("quality_issues_sensor_idx").on(t.sensorId)],
);

/** Append-only (triggers block UPDATE/DELETE) and hash-chained (AUD-1). */
export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** When it happened (UTC). */
  ts: text("ts").notNull(),
  /** A signed-in user, the system (scheduler, inbox, seed) or an anonymous request. */
  actorType: text("actor_type", { enum: ["user", "system", "anonymous"] }).notNull(),
  /** User id, when a user. */
  actorId: integer("actor_id"),
  /** Username or system name at the time. */
  actorName: text("actor_name"),
  /** The user's role at the time. */
  actorRole: text("actor_role"),
  /** Client address. */
  ip: text("ip"),
  /** What happened, e.g. `setting.update`, `import.commit`, `database.download`. */
  action: text("action").notNull(),
  /** Kind of thing changed. */
  entityType: text("entity_type"),
  /** Which one. */
  entityId: text("entity_id"),
  /** State before the change (JSON). */
  beforeJson: text("before_json"),
  /** State after the change, or the details (JSON). */
  afterJson: text("after_json"),
  /** Request id; the Logs page shows every log line of that request. */
  requestId: text("request_id"),
  /** HTTP status of the request. */
  statusCode: integer("status_code"),
  /** Hash of the previous row (the chain). */
  prevHash: text("prev_hash").notNull(),
  /** SHA-256 over this row and prev_hash; Verify the chain recomputes it. */
  hash: text("hash").notNull().unique(),
});

/**
 * Reading overrides (SPEC §4.9): separate, audited, reversible rows applied on read in the
 * adjusted layer (packages/core analytics/layers.ts). Never deleted: "revert" sets reverted_at.
 */
export const readingOverrides = sqliteTable(
  "reading_overrides",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** Sensor whose readings it changes. */
    sensorId: integer("sensor_id")
      .notNull()
      .references(() => sensors.id),
    /** Inclusive device-hour range, `YYYY-MM-DD HH:MM`. */
    rangeStart: text("range_start").notNull(),
    /** Last device hour, inclusive. */
    rangeEnd: text("range_end").notNull(),
    /** set a value, scale by a factor, exclude, mark a real zero, or spread a known total. */
    op: text("op", { enum: ["set", "scale", "exclude", "real_zero", "known_total"] }).notNull(),
    /** The value, factor or total the operation uses. */
    value: real("value"),
    /** Why (required). */
    reason: text("reason").notNull(),
    /** Who made it. */
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    /** When it was reverted; null while it applies. */
    revertedAt: text("reverted_at"),
    /** Who reverted it. */
    revertedBy: text("reverted_by"),
  },
  (t) => [index("reading_overrides_sensor_idx").on(t.sensorId)],
);

/**
 * Effective-dated RPP prices (editable copy of the §5.1 seeds; seeded once on first start).
 * `prices_json` maps period → ¢/kWh or null ("needs price"). Never deleted: end-date a row.
 */
export const tariffPrices = sqliteTable(
  "tariff_prices",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** Price plan: time-of-use, ultra-low overnight or tiered. */
    plan: text("plan", { enum: ["tou", "ulo", "tiered"] }).notNull(),
    /** First day the prices apply. */
    effectiveFrom: text("effective_from").notNull(),
    /** Last day; null = still in effect. */
    effectiveTo: text("effective_to"),
    pricesJson: text("prices_json").notNull(),
    /** Checked against the official source. */
    verified: integer("verified", { mode: "boolean" }).notNull(),
    /** Where the prices come from. */
    source: text("source").notNull(),
    updatedAt: text("updated_at").notNull(),
    updatedBy: text("updated_by").notNull(),
  },
  (t) => [index("tariff_prices_plan_idx").on(t.plan, t.effectiveFrom)],
);

/** Key → JSON value for app-wide settings; a missing key means the built-in default. */
export const settings = sqliteTable("settings", {
  /** Setting name, e.g. `backup.nightly` (packages/schema SETTINGS lists them all). */
  key: text("key").primaryKey(),
  valueJson: text("value_json").notNull(),
  updatedAt: text("updated_at").notNull(),
  updatedBy: text("updated_by").notNull(),
});

/**
 * Rate sources (SPEC §4.15 RS-1): pages "Check for rate updates" may fetch. The template lives in
 * `rate_template_versions`; `version` names the one in use.
 */
export const rateSources = sqliteTable("rate_sources", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Display name. */
  name: text("name").notNull(),
  /** The https page a check reads. */
  url: text("url").notNull(),
  /** Read by Check for rate updates. */
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  /** The template version in use. */
  version: integer("version").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  updatedBy: text("updated_by").notNull(),
});

/** Every saved template, numbered per source; rows are only added (a restore saves a new one). */
export const rateTemplateVersions = sqliteTable(
  "rate_template_versions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** The rate source (rate_sources.id). */
    sourceId: integer("source_id").notNull(),
    /** Version number, 1, 2, … per source. */
    version: integer("version").notNull(),
    /** The template (docs/RATE-TEMPLATES.md), JSON. */
    templateJson: text("template_json").notNull(),
    /** When it was saved. */
    savedAt: text("saved_at").notNull(),
    /** Who saved it. */
    savedBy: text("saved_by").notNull(),
    /** Optional note for the version. */
    note: text("note"),
  },
  (t) => [uniqueIndex("rate_template_versions_source_idx").on(t.sourceId, t.version)],
);

/**
 * Tenant statements (SPEC §4.16): drafts store parameters; issued rows freeze the document
 * snapshot, PDF bytes and SHA-256. Issued / void rows are immutable (DB triggers).
 */
export const statements = sqliteTable(
  "statements",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** draft | issued | void */
    status: text("status", { enum: ["draft", "issued", "void"] }).notNull(),
    /** Calendar month, Hydro One bill period, or custom range. */
    kind: text("kind", { enum: ["month", "bill", "custom"] }).notNull(),
    /** Inclusive local start date (`YYYY-MM-DD`). */
    periodFrom: text("period_from").notNull(),
    /** Inclusive local end date (`YYYY-MM-DD`). */
    periodTo: text("period_to").notNull(),
    /**
     * Optional fixed-charge override for this statement (`CoachFixedCharge` JSON); null means
     * use the coach.fixedCharge setting at preview/issue time.
     */
    fixedChargeJson: text("fixed_charge_json"),
    /** Issued number (`CP-2026-001`); null while draft. */
    number: text("number"),
    /** Issue date in America/Toronto (`YYYY-MM-DD`); null while draft. */
    issueDate: text("issue_date"),
    /** Due date (issue + statements.dueDays); null while draft. */
    dueDate: text("due_date"),
    /** Frozen StatementDoc JSON at issue; null while draft. */
    snapshotJson: text("snapshot_json"),
    /** Issued PDF bytes; null while draft. */
    pdfBlob: blob("pdf_blob", { mode: "buffer" }),
    /** SHA-256 hex of pdf_blob at issue; null while draft. */
    pdfSha256: text("pdf_sha256"),
    /** Why it was voided; null unless void. */
    voidReason: text("void_reason"),
    /** When it was voided (UTC); null unless void. */
    voidedAt: text("voided_at"),
    /** The voided statement this draft / re-issue came from. */
    reissueOfId: integer("reissue_of_id"),
    createdAt: text("created_at").notNull(),
    createdBy: text("created_by").notNull(),
    updatedAt: text("updated_at").notNull(),
    updatedBy: text("updated_by").notNull(),
  },
  (t) => [
    uniqueIndex("statements_number_idx").on(t.number),
    index("statements_period_idx").on(t.periodFrom, t.periodTo),
    index("statements_status_idx").on(t.status),
  ],
);
