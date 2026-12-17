/**
 * SQLite schema (SPEC §5, Phase 2 subset). Timestamps are ISO-8601 UTC strings.
 * Refinement vs SPEC §5: readings are unique per (sensor, granularity, period_key), where
 * period_key is the device-local text for Efergy/xlsx (the device clock is the identity) and the
 * UTC instant for Green Button. `source` records which kind of file supplied the winning value.
 */
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ["admin", "editor", "viewer"] }).notNull(),
  createdAt: text("created_at").notNull(),
  disabledAt: text("disabled_at"),
  failedLogins: integer("failed_logins").notNull().default(0),
  lockedUntil: text("locked_until"),
});

/** AUTH-3: one-time invite links. Only the token's SHA-256 is stored. */
export const invites = sqliteTable(
  "invites",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tokenHash: text("token_hash").notNull().unique(),
    username: text("username").notNull(),
    role: text("role", { enum: ["admin", "editor", "viewer"] }).notNull(),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    usedAt: text("used_at"),
    usedBy: integer("used_by").references(() => users.id),
    revokedAt: text("revoked_at"),
  },
  (t) => [index("invites_username_idx").on(t.username)],
);

/** AUTH-3: admin-issued one-time password-reset links. Only the token's SHA-256 is stored. */
export const passwordResets = sqliteTable(
  "password_resets",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tokenHash: text("token_hash").notNull().unique(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    usedAt: text("used_at"),
    revokedAt: text("revoked_at"),
  },
  (t) => [index("password_resets_user_idx").on(t.userId)],
);

export const sessions = sqliteTable(
  "sessions",
  {
    /** sha256 of the cookie token; the token itself is never stored. */
    idHash: text("id_hash").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    csrfToken: text("csrf_token").notNull(),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
    ip: text("ip"),
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const sensors = sqliteTable("sensors", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  externalId: text("external_id").notNull().unique(),
  kind: text("kind", { enum: ["ct", "meter"] }).notNull(),
  name: text("name").notNull(),
  /** `SensorSettings` (packages/schema), JSON. */
  settingsJson: text("settings_json").notNull(),
  createdAt: text("created_at").notNull(),
});

export const sourceFiles = sqliteTable("source_files", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sha256: text("sha256").notNull().unique(),
  filename: text("filename").notNull(),
  kind: text("kind", { enum: ["efergy_csv", "xlsx", "espi_xml"] }).notNull(),
  granularity: text("granularity", { enum: ["hour", "day", "month"] }).notNull(),
  sensorIdsJson: text("sensor_ids_json").notNull(),
  rangeStart: text("range_start").notNull(),
  rangeEnd: text("range_end").notNull(),
  rowCount: integer("row_count").notNull(),
  statsJson: text("stats_json").notNull(),
  /** Relative to CONFIG_DIR. */
  archivePath: text("archive_path").notNull(),
  importOrder: integer("import_order").notNull().unique(),
  importedAt: text("imported_at").notNull(),
  importedBy: text("imported_by").notNull(),
});

/** Every row exactly as imported, duplicates included. Immutable; the source for rebuilds. */
export const rawRows = sqliteTable(
  "raw_rows",
  {
    sourceFileId: integer("source_file_id")
      .notNull()
      .references(() => sourceFiles.id),
    lineNo: integer("line_no").notNull(),
    sensorId: integer("sensor_id")
      .notNull()
      .references(() => sensors.id),
    granularity: text("granularity", { enum: ["hour", "day", "month"] }).notNull(),
    periodKey: text("period_key").notNull(),
    kwh: real("kwh").notNull(),
    /** Green Button extras as given in the file: {c: cost CAD, t: tou code, q: quality}. */
    extraJson: text("extra_json"),
  },
  (t) => [
    primaryKey({ columns: [t.sourceFileId, t.lineNo, t.sensorId] }),
    index("raw_rows_lookup_idx").on(t.sourceFileId, t.sensorId, t.granularity, t.periodKey),
  ],
);

export const readings = sqliteTable(
  "readings",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    sensorId: integer("sensor_id")
      .notNull()
      .references(() => sensors.id),
    granularity: text("granularity", { enum: ["hour", "day", "month"] }).notNull(),
    periodKey: text("period_key").notNull(),
    periodStartUtc: text("period_start_utc").notNull(),
    kwh: real("kwh").notNull(),
    source: text("source", { enum: ["efergy", "xlsx", "hydro_one_meter"] }).notNull(),
    sourceFileId: integer("source_file_id")
      .notNull()
      .references(() => sourceFiles.id),
    quality: text("quality"),
    included: integer("included", { mode: "boolean" }),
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
    sourceFileId: integer("source_file_id")
      .notNull()
      .references(() => sourceFiles.id),
    sensorId: integer("sensor_id")
      .notNull()
      .references(() => sensors.id),
    periodStart: text("period_start").notNull(),
    periodEnd: text("period_end").notNull(),
    days: integer("days").notNull(),
    billDate: text("bill_date"),
    dueDate: text("due_date"),
    kwh: real("kwh"),
    totalCad: real("total_cad"),
    amountDueCad: real("amount_due_cad"),
    equalBilling: integer("equal_billing", { mode: "boolean" }).notNull(),
    componentsJson: text("components_json").notNull(),
    linesJson: text("lines_json").notNull(),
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
    sensorId: integer("sensor_id")
      .notNull()
      .references(() => sensors.id),
    granularity: text("granularity", { enum: ["hour", "day", "month"] }).notNull(),
    periodKey: text("period_key").notNull(),
    keptKwh: real("kept_kwh").notNull(),
    keptSourceFileId: integer("kept_source_file_id")
      .notNull()
      .references(() => sourceFiles.id),
    otherKwh: real("other_kwh").notNull(),
    otherSourceFileId: integer("other_source_file_id")
      .notNull()
      .references(() => sourceFiles.id),
    reason: text("reason", { enum: ["non_dropout", "newer_export"] }).notNull(),
  },
  (t) => [index("import_conflicts_sensor_idx").on(t.sensorId, t.granularity, t.periodKey)],
);

export const qualityIssues = sqliteTable(
  "quality_issues",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    sensorId: integer("sensor_id")
      .notNull()
      .references(() => sensors.id),
    kind: text("kind").notNull(),
    start: text("start").notNull(),
    end: text("end").notNull(),
    hours: integer("hours").notNull(),
    kwhAffected: real("kwh_affected").notNull(),
    excluded: integer("excluded", { mode: "boolean" }).notNull(),
    detail: text("detail"),
  },
  (t) => [index("quality_issues_sensor_idx").on(t.sensorId)],
);

/** Append-only (triggers block UPDATE/DELETE) and hash-chained (AUD-1). */
export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ts: text("ts").notNull(),
  actorType: text("actor_type", { enum: ["user", "system", "anonymous"] }).notNull(),
  actorId: integer("actor_id"),
  actorName: text("actor_name"),
  actorRole: text("actor_role"),
  ip: text("ip"),
  action: text("action").notNull(),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  beforeJson: text("before_json"),
  afterJson: text("after_json"),
  requestId: text("request_id"),
  statusCode: integer("status_code"),
  prevHash: text("prev_hash").notNull(),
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
    sensorId: integer("sensor_id")
      .notNull()
      .references(() => sensors.id),
    /** Inclusive device-hour range, `YYYY-MM-DD HH:MM`. */
    rangeStart: text("range_start").notNull(),
    rangeEnd: text("range_end").notNull(),
    op: text("op", { enum: ["set", "scale", "exclude", "real_zero", "known_total"] }).notNull(),
    value: real("value"),
    reason: text("reason").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    revertedAt: text("reverted_at"),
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
    plan: text("plan", { enum: ["tou", "ulo", "tiered"] }).notNull(),
    effectiveFrom: text("effective_from").notNull(),
    effectiveTo: text("effective_to"),
    pricesJson: text("prices_json").notNull(),
    verified: integer("verified", { mode: "boolean" }).notNull(),
    source: text("source").notNull(),
    updatedAt: text("updated_at").notNull(),
    updatedBy: text("updated_by").notNull(),
  },
  (t) => [index("tariff_prices_plan_idx").on(t.plan, t.effectiveFrom)],
);

/** Key → JSON value for app-wide settings; a missing key means the built-in default. */
export const settings = sqliteTable("settings", {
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
  name: text("name").notNull(),
  url: text("url").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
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
    sourceId: integer("source_id").notNull(),
    version: integer("version").notNull(),
    templateJson: text("template_json").notNull(),
    savedAt: text("saved_at").notNull(),
    savedBy: text("saved_by").notNull(),
    note: text("note"),
  },
  (t) => [uniqueIndex("rate_template_versions_source_idx").on(t.sourceId, t.version)],
);
