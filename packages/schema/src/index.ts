/**
 * Zod schemas shared by api and web. Defaults mirror `@coachpotato/core` (checked in tests).
 */
import {
  DELIVERY_FIELDS,
  type DeliveryField,
  RATE_DATE_FORMATS,
  RATE_SOURCE_TYPES,
  RATE_TARGETS,
  RATE_UNITS,
  templateProblems,
} from "@coachpotato/core";
import { z } from "zod";

export const ClockMode = z.enum(["device_standard_time", "local_with_dst", "fixed_offset"]);
export type ClockMode = z.infer<typeof ClockMode>;

export const TierProration = z.enum(["calendar_month_parts", "daily"]);
export type TierProration = z.infer<typeof TierProration>;

export const SensorRole = z.enum(["whole_home", "sub_unit"]);
export type SensorRole = z.infer<typeof SensorRole>;

export const QualityClass = z.enum([
  "ok",
  "gap",
  "dropout",
  "suspect_edge",
  "outlier",
  "flatline",
  "dst_ambiguous",
  "estimated",
]);
export type QualityClass = z.infer<typeof QualityClass>;

const positive = z.number().positive();
const nonNegative = z.number().min(0);

/** Per-sensor settings (SPEC §3, §5). All editable in the UI. */
export const SensorSettings = z.object({
  role: SensorRole.default("sub_unit"),
  /**
   * Not shown in Settings: imported files already carry kWh worked out with the hub's own voltage
   * (a scale error is the calibration factor's job). Kept for live capture (Phase 8: A × V).
   */
  voltage: positive.default(240),
  calibrationFactor: positive.default(1),
  clockMode: ClockMode.default("device_standard_time"),
  /** For clockMode `fixed_offset`: minutes east of UTC (−240 = UTC−04:00). */
  clockOffsetMinutes: z.int().min(-720).max(840).nullable().default(null),
  dropoutMinHours: z.int().min(1).default(3),
  edgeFactor: nonNegative.default(0.5),
  edgeFallbackKwh: nonNegative.default(0.3),
  edgeMinOkHours: z.int().min(1).default(168),
  edgeDupRatio: z.number().min(1).default(2),
  serviceAmps: positive.default(200),
  serviceVolts: positive.default(240),
  outlierK: positive.default(6),
  outlierMadFloorRel: nonNegative.default(1),
  outlierMadFloorKwh: nonNegative.default(0.2),
  outlierWindowWeeks: z.int().min(1).default(4),
  outlierMinSamples: z.int().min(1).default(6),
  flatlineHours: z.int().min(2).default(6),
});
export type SensorSettings = z.infer<typeof SensorSettings>;

const isoDate = z.iso.date();
const cents = z.number().positive().nullable();

export const PriceRow = z
  .discriminatedUnion("plan", [
    z.object({ plan: z.literal("tou"), prices: z.object({ off: cents, mid: cents, on: cents }) }),
    z.object({
      plan: z.literal("ulo"),
      prices: z.object({ ultra_low: cents, off: cents, mid: cents, on: cents }),
    }),
    z.object({ plan: z.literal("tiered"), prices: z.object({ tier1: cents, tier2: cents }) }),
  ])
  .and(
    z.object({
      effectiveFrom: isoDate,
      effectiveTo: isoDate.nullable(),
      verified: z.boolean(),
      source: z.string().min(1),
    }),
  );
export type PriceRow = z.infer<typeof PriceRow>;

export const Holiday = z.object({
  name: z.string().min(1),
  date: isoDate,
  observed: isoDate,
});
export type Holiday = z.infer<typeof Holiday>;

export const PercentRow = z.object({
  effectiveFrom: isoDate,
  effectiveTo: isoDate.nullable(),
  percent: z.number().min(0).max(100),
  source: z.string().min(1),
});
export type PercentRow = z.infer<typeof PercentRow>;

// ── Phase 4: editable settings (SPEC §4.9) ──────────────────────────────────────────────

const hourOfDay = z.int().min(0).max(24);
const month = z.int().min(1).max(12);
const deviceHour = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:00$/, "YYYY-MM-DD HH:00");

export const PeriodRule = z
  .object({
    season: z.enum(["summer", "winter", "any"]),
    dayType: z.enum(["weekday", "weekend_holiday", "any"]),
    fromHour: hourOfDay,
    toHour: hourOfDay,
    period: z.string().min(1),
  })
  .refine((r) => r.fromHour < r.toHour, "“From” hour must be before “to” hour");
export type PeriodRule = z.infer<typeof PeriodRule>;

const periodDefinition = <P extends [string, ...string[]]>(periods: P) =>
  z.object({
    plan: z.enum(["tou", "ulo", "tiered"]),
    effectiveFrom: isoDate,
    defaultPeriod: z.enum(periods),
    rules: z.array(PeriodRule.and(z.object({ period: z.enum(periods) }))).max(48),
  });
export const TouPeriods = periodDefinition(["off", "mid", "on"]);
export const UloPeriods = periodDefinition(["ultra_low", "off", "mid", "on"]);

export const MonthRange = z
  .object({ from: month, to: month })
  .refine((r) => r.from <= r.to, "The summer season must start before it ends");

export const TierThresholds = z.object({
  winter: z.number().positive(),
  summer: z.number().positive(),
});

export const ExtraHoliday = z.object({ date: isoDate, name: z.string().min(1).max(80) });

export const CoachFixedCharge = z.object({
  mode: z.enum(["not_included", "kwh_share", "half", "fixed_percent", "none"]),
  percent: z.number().min(0).max(100).nullable().default(null),
});

/** Volumetric rates for the coach-house statement; null = derive them from the bills. */
export const CoachRates = z
  .object({
    deliveryFixedPerDay: z.number().min(0),
    deliveryCentsPerKwh: z.number().min(0),
    regulatoryCentsPerKwh: z.number().min(0),
  })
  .nullable();

export const RateClass = z.enum(["UR", "R1", "R2"]);
const ratePart = z.number().min(-100).max(1000).nullable();

/** One dated row of Hydro One residential delivery and regulatory rates (SPEC EFC-2). */
export const DeliveryRateRow = z
  .object({
    rateClass: RateClass,
    effectiveFrom: isoDate,
    effectiveTo: isoDate.nullable(),
    serviceChargeMonthly: ratePart,
    distributionCentsPerKwh: ratePart,
    transmissionNetworkCentsPerKwh: ratePart,
    transmissionConnectionCentsPerKwh: ratePart,
    lossFactor: z.number().min(1).max(1.5).nullable(),
    wmsCentsPerKwh: ratePart,
    rrrpCentsPerKwh: ratePart,
    smeMonthly: ratePart,
    sssAdminMonthly: ratePart,
    drpCapMonthly: ratePart,
    verified: z.boolean(),
    source: z.string().trim().min(1).max(500),
    sourceUrl: z.string().trim().max(500).nullable(),
  })
  .refine((r) => r.effectiveTo === null || r.effectiveFrom <= r.effectiveTo, {
    message: "A row must start before it ends",
  });
export type DeliveryRateRow = z.infer<typeof DeliveryRateRow>;

/**
 * Every editable app-wide setting: key → schema. A key that isn't stored uses the default the
 * API takes from @coachpotato/core's seeds (never an invented number).
 */
export const SETTINGS = {
  "instance.name": z.string().trim().min(1).max(40),
  "tariff.periods.tou": TouPeriods,
  "tariff.periods.ulo": UloPeriods,
  "tariff.summer": MonthRange,
  "tariff.tierThresholds": TierThresholds,
  "tariff.oer": z.array(PercentRow).max(50),
  "tariff.hst": z.array(PercentRow).max(50),
  "holidays.extra": z.array(ExtraHoliday).max(100),
  "holidays.removed": z.array(isoDate).max(100),
  "plans.completeThreshold": z.number().min(0.5).max(1),
  "coach.fixedCharge": CoachFixedCharge,
  "coach.gapEstimation": z.boolean(),
  "coach.rates": CoachRates,
  /** Hydro One residential rate class (EFC-2). */
  "delivery.rateClass": RateClass,
  "delivery.rates": z.array(DeliveryRateRow).max(200),
  /** The plan the account is billed on; estimated energy uses its prices (EFC-3). */
  "account.plan": z.enum(["tou", "ulo", "tiered"]),
  "backup.nightly": z.boolean(),
  "backup.hour": z.int().min(0).max(23),
  "backup.keep": z.int().min(1).max(365),
  /** LOG-1: log files are kept this many days, or until they total `logs.maxMb`. */
  "logs.retentionDays": z.int().min(1).max(365),
  "logs.maxMb": z.int().min(5).max(2000),
  // Tenant statements (SPEC §4.16 TS-9). Personal fields are redacted in audit (TS-10).
  "statements.issuerName": z.string().trim().max(120),
  "statements.issuerAddress": z.string().trim().max(500),
  "statements.issuerContact": z.string().trim().max(200),
  "statements.tenantName": z.string().trim().max(120),
  "statements.tenantUnit": z.string().trim().max(80),
  "statements.tenantAddress": z.string().trim().max(500),
  "statements.dueDays": z.int().min(0).max(120),
  "statements.payment": z.string().trim().max(2000),
  "statements.basis": z.string().trim().min(1).max(500),
  "statements.hstMode": z.enum(["pass_through", "charged"]),
  "statements.hstNumber": z.string().trim().max(40),
  "statements.prefix": z
    .string()
    .trim()
    .min(1)
    .max(12)
    .regex(/^[A-Za-z0-9]+$/, "Use letters and digits only"),
} as const;
export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS)[K]>;
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

/** Setting keys whose values are personal (issuer / tenant); audit records the key only. */
export const STATEMENTS_PERSONAL_KEYS = [
  "statements.issuerName",
  "statements.issuerAddress",
  "statements.issuerContact",
  "statements.tenantName",
  "statements.tenantUnit",
  "statements.tenantAddress",
  "statements.payment",
  "statements.hstNumber",
] as const satisfies readonly SettingKey[];
export type StatementsPersonalKey = (typeof STATEMENTS_PERSONAL_KEYS)[number];
export const isStatementsPersonalKey = (k: string): k is StatementsPersonalKey =>
  (STATEMENTS_PERSONAL_KEYS as readonly string[]).includes(k);

export const OverrideOp = z.enum(["set", "scale", "exclude", "real_zero", "known_total"]);
export const NewOverride = z.object({
  sensorId: z.int().positive().optional(),
  from: deviceHour,
  to: deviceHour,
  op: OverrideOp,
  value: z.number().min(0).max(1_000_000).nullable(),
  reason: z.string().trim().min(3, "Give a reason (at least 3 characters)").max(500),
});
export type NewOverride = z.infer<typeof NewOverride>;

export const Layer = z.enum(["raw", "cleaned", "adjusted", "calibrated"]);
export type Layer = z.infer<typeof Layer>;

export const TariffPriceEdit = z.object({
  effectiveFrom: isoDate,
  effectiveTo: isoDate.nullable(),
  prices: z.record(z.string(), cents),
  verified: z.boolean(),
  source: z.string().trim().min(1).max(300),
});
export type TariffPriceEdit = z.infer<typeof TariffPriceEdit>;

/** AUTH-1 password length (the API checks; the forms say so). */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

/**
 * AUTH-3 roles. They nest: an admin can do everything an editor can, an editor everything a
 * viewer can. The API enforces them per route (`config.access`); the UI only hides controls.
 */
export const Role = z.enum(["viewer", "editor", "admin"]);
export type Role = z.infer<typeof Role>;

const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2 };

/** True when `role` includes everything `min` may do. */
export function roleAtLeast(role: Role, min: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[min];
}

/**
 * A route's access level: `public` (no sign-in), a minimum role, or `control` (the CLI's token,
 * checked by the route itself).
 */
export type Access = "public" | Role | "control";

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  viewer: "Read-only: dashboards, reports and exports.",
  editor: "Viewer, plus imports, overrides, sensor and tariff settings, and rebuilds.",
  admin: "Everything: users, backups, restore, factory reset and the audit log.",
};

/** The minimum role that may change a setting. Backup and log settings are admin-only. */
export function settingMinRole(key: string): Role {
  return key.startsWith("backup.") || key.startsWith("logs.") ? "admin" : "editor";
}

/**
 * LOG-1..3 log entries (disposable, rotated; separate from the permanent audit log).
 * Server categories: http (one line per request), import, system, error.
 * Client categories (LOG-2): error, unhandled_rejection, console, network, navigation,
 * interaction, performance, app.
 */
export const LOG_SOURCES = ["server", "client"] as const;
export type LogSource = (typeof LOG_SOURCES)[number];
export const SERVER_LOG_CATEGORIES = ["http", "import", "system", "error"] as const;
export const CLIENT_LOG_CATEGORIES = [
  "error",
  "unhandled_rejection",
  "console",
  "network",
  "navigation",
  "interaction",
  "performance",
  "app",
] as const;
export type ClientLogCategory = (typeof CLIENT_LOG_CATEGORIES)[number];
export const LOG_CATEGORIES = [
  ...new Set([...SERVER_LOG_CATEGORIES, ...CLIENT_LOG_CATEGORIES]),
] as LogCategory[];
export type LogCategory =
  (typeof SERVER_LOG_CATEGORIES)[number] | (typeof CLIENT_LOG_CATEGORIES)[number];
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** One event from the browser (LOG-2). The server adds the user, role and time it arrived. */
export const ClientLogEvent = z.object({
  ts: z.iso.datetime(),
  category: z.enum(CLIENT_LOG_CATEGORIES),
  level: z.enum(LOG_LEVELS),
  summary: z.string().min(1).max(500),
  page: z.string().max(300).optional(),
  requestId: z.uuid().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});
export type ClientLogEvent = z.infer<typeof ClientLogEvent>;
export const ClientLogBatch = z.object({
  sessionId: z.string().max(64),
  events: z.array(ClientLogEvent).min(1).max(50),
});
export type ClientLogBatch = z.infer<typeof ClientLogBatch>;

// ── Rate sources and templates (SPEC §4.15) ────────────────────────────────────────────────

const pattern = z
  .string()
  .min(1)
  .max(500)
  .refine(
    (p) => {
      try {
        new RegExp(p, "i");
        return true;
      } catch {
        return false;
      }
    },
    { message: "Not a valid regular expression" },
  );
const RateUnitZ = z.enum(RATE_UNITS);
const CellRefZ = z.strictObject({
  row: pattern,
  column: pattern,
  unit: RateUnitZ,
  optional: z.boolean().optional(),
});
const TextRefZ = z.strictObject({ pattern, unit: RateUnitZ, optional: z.boolean().optional() });
const ValueRefZ = z.union([CellRefZ, TextRefZ]);
const DateSpecZ = z.strictObject({ pattern, format: z.enum(RATE_DATE_FORMATS) });

/** A declarative rate template (RS-2). Parsed as data; nothing in it is ever executed. */
export const RateTemplate = z
  .strictObject({
    schema: z.literal(1),
    target: z.enum(RATE_TARGETS),
    sourceType: z.enum(RATE_SOURCE_TYPES),
    absent: z.array(z.string().max(20)).max(20).optional(),
    effectiveFrom: DateSpecZ.optional(),
    effectiveTo: z.discriminatedUnion("rule", [
      z.strictObject({ rule: z.literal("open") }),
      z.strictObject({ rule: z.literal("months"), months: z.int().min(1).max(60) }),
      z.strictObject({ rule: z.literal("inherit") }),
    ]),
    carryOver: z.array(z.enum(DELIVERY_FIELDS as [DeliveryField, ...DeliveryField[]])).optional(),
    blocks: z
      .array(
        z.strictObject({
          locator: z.strictObject({
            selector: z.string().min(1).max(200).optional(),
            index: z.int().min(0).max(200).optional(),
            after: pattern.optional(),
            start: pattern.optional(),
            end: pattern.optional(),
          }),
          effectiveFrom: DateSpecZ.optional(),
          records: z
            .array(
              z.strictObject({
                key: z.string().min(1).max(20),
                fields: z.record(
                  z.string().min(1).max(60),
                  z.strictObject({
                    value: ValueRefZ.optional(),
                    sum: z.array(ValueRefZ).min(2).max(8).optional(),
                    range: z.tuple([z.number(), z.number()]),
                  }),
                ),
              }),
            )
            .min(1)
            .max(20),
        }),
      )
      .min(1)
      .max(20),
    notes: z.string().max(2000).optional(),
  })
  .superRefine((t, ctx) => {
    for (const message of templateProblems(t)) ctx.addIssue({ code: "custom", message });
  });
export type RateTemplateInput = z.infer<typeof RateTemplate>;

const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .refine((u) => URL.canParse(u) && new URL(u).protocol === "https:", {
    message: "Only https:// addresses can be fetched",
  });

export const RateSourceEdit = z.strictObject({
  name: z.string().trim().min(1).max(80),
  url: httpsUrl,
  enabled: z.boolean(),
});

// --- About (GET /api/about) ------------------------------------------------------------------

/** One open-source component shipped in the image (generated with THIRD_PARTY_NOTICES.md). */
export interface AboutComponent {
  name: string;
  version: string;
  licence: string;
  homepage: string;
  kind: "package" | "runtime" | "base image" | "bundled";
}

/** Admin-only runtime facts: an allow-list, never a generic env dump or anything secret. */
export interface AboutRuntime {
  node: string;
  platform: string;
  os: string;
  uptimeSeconds: number;
  timeZone: string;
  serverTime: string;
  database: {
    sqlite: string;
    migrations: number;
    latestMigration: string | null;
    sizeBytes: number;
    configDir: string;
    inboxDir: string | null;
    inboxWritable: boolean;
    backupCopy: {
      dir: string;
      writable: boolean;
      last: { at: string; ok: boolean; error: string | null } | null;
    } | null;
  };
  container: {
    kind: "Unraid" | "Docker" | "Not in a container";
    hostOs: string | null;
    hostName: string | null;
    containerName: string | null;
    puid: string | null;
    pgid: string | null;
    umask: string | null;
    runningAs: string | null;
    uploadMaxMb: number;
    logLevel: string;
    trustProxy: string;
    port: number;
  };
}

export interface AboutResponse {
  app: {
    name: string;
    version: string;
    /** No build metadata (a local or dev build): version from package.json, no commit/date. */
    dev: boolean;
    commit: string | null;
    commitUrl: string | null;
    buildDate: string | null;
    releaseNotesUrl: string;
    repoUrl: string;
    licence: string;
    copyright: string;
    credit: string;
  };
  components: {
    /** Packages from the production tree; `count` adds the runtime, base image and assets. */
    packages: number;
    count: number;
    items: AboutComponent[];
    noticesUrl: string;
  };
  /** Admins only; absent for other roles. */
  runtime?: AboutRuntime;
}
