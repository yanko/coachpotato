/**
 * App-wide settings and the editable tariff (SPEC §4.9). Every value defaults to the seeds in
 * @coachpotato/core (BUILD-PROMPT §5), so a fresh install prices exactly like the goldens, and every
 * change is a stored, audited row.
 */
import {
  DELIVERY_RATE_SEEDS,
  type EnergyCostOptions,
  HST_SEEDS,
  holidayDateSet,
  OER_SEEDS,
  oebHolidaySeeds,
  type PriceRow,
  RPP_PRICE_SEEDS,
  SUMMER_MONTHS,
  TIER_THRESHOLDS_KWH,
  TOU_PERIODS,
  ULO_PERIODS,
} from "@coachpotato/core";
import {
  isStatementsPersonalKey,
  SETTINGS,
  type SettingKey,
  type SettingValue,
} from "@coachpotato/schema";
import { asc, eq } from "drizzle-orm";
import { type Actor, writeAudit } from "./audit.ts";
import type { Db } from "./db/index.ts";
import { settings, tariffPrices } from "./db/schema.ts";
import { ensureRateSourceSeeds } from "./rates/seed.ts";

/** Built-in defaults: the core seeds, or plain app defaults (instance name, backups). */
export const SETTING_DEFAULTS: { [K in SettingKey]: SettingValue<K> } = {
  "instance.name": "coachpotato",
  "tariff.periods.tou": TOU_PERIODS,
  "tariff.periods.ulo": ULO_PERIODS,
  "tariff.summer": { ...SUMMER_MONTHS },
  "tariff.tierThresholds": { ...TIER_THRESHOLDS_KWH },
  "tariff.oer": OER_SEEDS,
  "tariff.hst": HST_SEEDS,
  "holidays.extra": [],
  "holidays.removed": [],
  "plans.completeThreshold": 0.9,
  // Default: the account's fixed charge is shown separately, not split (SPEC §4.5).
  "coach.fixedCharge": { mode: "not_included", percent: null },
  "coach.gapEstimation": false,
  "coach.rates": null,
  "delivery.rateClass": "R1",
  "delivery.rates": DELIVERY_RATE_SEEDS,
  "account.plan": "tou",
  "backup.nightly": true,
  "backup.hour": 3,
  "backup.keep": 7,
  "logs.retentionDays": 14,
  "logs.maxMb": 50,
  "statements.issuerName": "",
  "statements.issuerAddress": "",
  "statements.issuerContact": "",
  "statements.tenantName": "",
  "statements.tenantUnit": "",
  "statements.tenantAddress": "",
  "statements.dueDays": 14,
  "statements.payment": "",
  "statements.basis":
    "Coach-house share of the household's Hydro One bills, measured by the in-house energy monitor, per our lease",
  "statements.hstMode": "pass_through",
  "statements.hstNumber": "",
  "statements.prefix": "CP",
};

/** TS-10: personal statement settings audit the field name only, never the value. */
const redactSetting = (key: SettingKey, value: unknown): unknown =>
  isStatementsPersonalKey(key) ? { set: value !== "" && value != null } : value;

export function getSetting<K extends SettingKey>(db: Db, key: K): SettingValue<K> {
  const row = db.select().from(settings).where(eq(settings.key, key)).get();
  if (!row) return SETTING_DEFAULTS[key];
  const parsed = SETTINGS[key].safeParse(JSON.parse(row.valueJson));
  // A stored value that no longer validates (schema change) falls back to the default.
  return (parsed.success ? parsed.data : SETTING_DEFAULTS[key]) as SettingValue<K>;
}

export interface SettingView {
  key: SettingKey;
  value: unknown;
  isDefault: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export function allSettings(db: Db): SettingView[] {
  const stored = new Map(
    db
      .select()
      .from(settings)
      .all()
      .map((r) => [r.key, r]),
  );
  return (Object.keys(SETTINGS) as SettingKey[]).map((key) => {
    const row = stored.get(key);
    return {
      key,
      value: getSetting(db, key),
      isDefault: !row,
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null,
    };
  });
}

/** Validate, store and audit one setting. `null` restores the default. */
export function putSetting(
  db: Db,
  key: SettingKey,
  value: unknown,
  audit: { actor: Actor; ip?: string; requestId?: string },
): unknown {
  const before = getSetting(db, key);
  const now = new Date().toISOString();
  const who = audit.actor.name ?? audit.actor.type;
  let after: unknown;
  db.transaction((tx) => {
    if (value === null) {
      tx.delete(settings).where(eq(settings.key, key)).run();
      after = SETTING_DEFAULTS[key];
    } else {
      after = SETTINGS[key].parse(value);
      tx.insert(settings)
        .values({ key, valueJson: JSON.stringify(after), updatedAt: now, updatedBy: who })
        .onConflictDoUpdate({
          target: settings.key,
          set: { valueJson: JSON.stringify(after), updatedAt: now, updatedBy: who },
        })
        .run();
    }
    writeAudit(db, {
      ...audit,
      action: value === null ? "setting.reset" : "setting.update",
      entityType: "setting",
      entityId: key,
      before: redactSetting(key, before),
      after: redactSetting(key, after),
    });
  });
  return after;
}

// ── Tariff prices ───────────────────────────────────────────────────────────────────────

export type TariffPriceRow = typeof tariffPrices.$inferSelect;

/** First start: copy the §5.1 seeds into the editable table (audited as the system), and the
 * rate sources (§4.15). */
export function ensureTariffSeeds(db: Db): void {
  ensureRateSourceSeeds(db);
  const any = db.select({ id: tariffPrices.id }).from(tariffPrices).limit(1).get();
  if (any) return;
  const now = new Date().toISOString();
  db.transaction((tx) => {
    for (const r of RPP_PRICE_SEEDS) {
      tx.insert(tariffPrices)
        .values({
          plan: r.plan,
          effectiveFrom: r.effectiveFrom,
          effectiveTo: r.effectiveTo,
          pricesJson: JSON.stringify(r.prices),
          verified: r.verified,
          source: r.source,
          updatedAt: now,
          updatedBy: "seed",
        })
        .run();
    }
    writeAudit(db, {
      actor: { type: "system", name: "seed" },
      action: "tariff.seed",
      entityType: "tariff_prices",
      after: { rows: RPP_PRICE_SEEDS.length, source: "BUILD-PROMPT §5.1" },
    });
  });
}

export function tariffRows(db: Db): TariffPriceRow[] {
  return db
    .select()
    .from(tariffPrices)
    .orderBy(asc(tariffPrices.plan), asc(tariffPrices.effectiveFrom))
    .all();
}

export const toPriceRow = (r: TariffPriceRow): PriceRow =>
  ({
    plan: r.plan,
    effectiveFrom: r.effectiveFrom,
    effectiveTo: r.effectiveTo,
    prices: JSON.parse(r.pricesJson),
    verified: r.verified,
    source: r.source,
  }) as PriceRow;

/** Rows of one plan whose effective ranges overlap `[from, to]`, other than `exceptId`. */
export function overlapping(
  db: Db,
  plan: TariffPriceRow["plan"],
  from: string,
  to: string | null,
  exceptId?: number,
): TariffPriceRow[] {
  return tariffRows(db).filter(
    (r) =>
      r.plan === plan &&
      r.id !== exceptId &&
      (to === null || r.effectiveFrom <= to) &&
      (r.effectiveTo === null || r.effectiveTo >= from),
  );
}

/** OEB holidays for the years, minus removed dates, plus extra ones (observed dates). */
export function holidaysFor(db: Db, fromYear: number, toYear: number): Set<string> {
  const removed = new Set(getSetting(db, "holidays.removed"));
  const set = holidayDateSet(oebHolidaySeeds(fromYear, toYear));
  for (const d of removed) set.delete(d);
  for (const h of getSetting(db, "holidays.extra")) set.add(h.date);
  return set;
}

export interface TariffConfig {
  prices: PriceRow[];
  costOptions: (
    years: [number, number],
  ) => Pick<
    EnergyCostOptions,
    "prices" | "holidays" | "touPeriods" | "uloPeriods" | "summerMonths" | "tierThresholds"
  >;
  threshold: number;
}

/** Everything pricing needs, as currently configured. */
export function tariffConfig(db: Db): TariffConfig {
  const prices = tariffRows(db).map(toPriceRow);
  const touPeriods = getSetting(db, "tariff.periods.tou");
  const uloPeriods = getSetting(db, "tariff.periods.ulo");
  const summerMonths = getSetting(db, "tariff.summer");
  const tierThresholds = getSetting(db, "tariff.tierThresholds");
  return {
    prices,
    threshold: getSetting(db, "plans.completeThreshold"),
    costOptions: ([y0, y1]) => ({
      prices,
      holidays: holidaysFor(db, y0, y1),
      touPeriods: touPeriods as EnergyCostOptions["touPeriods"],
      uloPeriods: uloPeriods as EnergyCostOptions["uloPeriods"],
      summerMonths,
      tierThresholds,
    }),
  };
}
