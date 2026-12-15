/**
 * Loading what @coachpotato/core's analytics need: a sensor's stored (cleaned) hours, its active
 * overrides, a layer, and the pricing options from Settings. Routes call these, then core.
 */
import {
  applyLayer,
  clockOf,
  currentPriceDate,
  DEFAULT_LAYER,
  type EnergyCostOptions,
  fillHours,
  type HourRecord,
  instantToDeviceText,
  type Layer,
  type Override,
  type QualityClass,
} from "@coachpotato/core";
import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./db/index.ts";
import { qualityIssues, readingOverrides, readings, sensors } from "./db/schema.ts";
import { sensorSettings } from "./ingest/derive.ts";
import { tariffConfig } from "./settings.ts";

export const SensorQuery = z.object({ sensor: z.coerce.number().int().positive().optional() });
export const LayerQuery = z.object({
  layer: z.enum(["raw", "cleaned", "adjusted", "calibrated"]).default(DEFAULT_LAYER),
});
export const HourText = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, "YYYY-MM-DD HH:MM");

export type Sensor = typeof sensors.$inferSelect;

/** The requested sensor, or the first CT sensor. */
export function pickSensor(db: Db, id: number | undefined): Sensor | undefined {
  if (id) return db.select().from(sensors).where(eq(sensors.id, id)).get();
  return db.select().from(sensors).where(eq(sensors.kind, "ct")).orderBy(asc(sensors.id)).get();
}

export const sensorView = (s: Sensor) => ({
  id: s.id,
  name: s.name,
  externalId: s.externalId,
  kind: s.kind,
  settings: sensorSettings(s.settingsJson),
});

/** The stored hours as a continuous series: the cleaned layer. */
/**
 * Meter readings are keyed by UTC instant. For the hourly analytics they are expressed as
 * device text on fixed EST (UTC−05:00): continuous hours with no DST gaps or repeats, priced
 * in real Toronto time by the `device_standard_time` clock.
 */
export const METER_CLOCK = "device_standard_time" as const;

export function loadCleaned(db: Db, sensorId: number): HourRecord[] {
  const rows = db
    .select({
      deviceText: readings.periodKey,
      startUtc: readings.periodStartUtc,
      kwh: readings.kwh,
      cls: readings.quality,
      included: readings.included,
      note: readings.note,
    })
    .from(readings)
    .where(and(eq(readings.sensorId, sensorId), eq(readings.granularity, "hour")))
    .all();
  return fillHours(
    rows.map((r) => ({
      deviceText: r.deviceText.includes("T")
        ? instantToDeviceText(r.startUtc, METER_CLOCK)
        : r.deviceText,
      kwh: r.kwh,
      cls: (r.cls ?? "ok") as QualityClass,
      included: r.included ?? true,
      note: r.note,
    })),
  );
}

export function loadIssues(db: Db, sensorId: number) {
  return db
    .select()
    .from(qualityIssues)
    .where(eq(qualityIssues.sensorId, sensorId))
    .orderBy(asc(qualityIssues.start))
    .all();
}

export type OverrideRow = typeof readingOverrides.$inferSelect;

export function overrideRows(db: Db, sensorId: number, activeOnly = false): OverrideRow[] {
  const where = activeOnly
    ? and(eq(readingOverrides.sensorId, sensorId), isNull(readingOverrides.revertedAt))
    : eq(readingOverrides.sensorId, sensorId);
  return db.select().from(readingOverrides).where(where).orderBy(asc(readingOverrides.id)).all();
}

export const toOverride = (r: OverrideRow): Override => ({
  id: r.id,
  from: r.rangeStart,
  to: r.rangeEnd,
  op: r.op,
  value: r.value,
});

/** A layer of a sensor's hours (default: calibrated), plus what built it. */
export function loadLayer(db: Db, s: Sensor, layer: Layer) {
  const cleaned = loadCleaned(db, s.id);
  const overrides = overrideRows(db, s.id, true).map(toOverride);
  const calibrationFactor = sensorSettings(s.settingsJson).calibrationFactor;
  const hours = applyLayer(cleaned, layer, { overrides, calibrationFactor });
  return { cleaned, hours, overrides, calibrationFactor };
}

const yearsOf = (hours: readonly HourRecord[]): [number, number] => {
  const y0 = Number(hours[0]?.deviceText.slice(0, 4) ?? new Date().getFullYear());
  const y1 = Number(hours.at(-1)?.deviceText.slice(0, 4) ?? y0);
  return [y0, y1 + 1];
};

/** Pricing options as configured in Settings; `current` prices = the row in effect today. */
export function costOptions(
  db: Db,
  s: Sensor,
  hours: readonly HourRecord[],
  q: { basis?: "measured" | "cleaned"; prices?: "current" | "historical" } = {},
): Omit<EnergyCostOptions, "from" | "to"> & { threshold: number } {
  const t = tariffConfig(db);
  const asOf =
    (q.prices ?? "current") === "current"
      ? currentPriceDate(new Date().toISOString().slice(0, 10), t.prices)
      : null;
  return {
    clockMode: s.kind === "meter" ? METER_CLOCK : clockOf(sensorSettings(s.settingsJson)),
    ...t.costOptions(yearsOf(hours)),
    basis: q.basis ?? "measured",
    ...(asOf ? { pricesAsOf: asOf } : {}),
    threshold: t.threshold,
  };
}

/** The (first) utility meter sensor, if any. */
export function meterSensor(db: Db): Sensor | undefined {
  return db.select().from(sensors).where(eq(sensors.kind, "meter")).orderBy(asc(sensors.id)).get();
}

/** A meter's hours keyed by UTC instant, with the utility's cost, TOU code and quality. */
export function loadMeterHours(db: Db, sensorId: number) {
  return db
    .select({
      startUtc: readings.periodStartUtc,
      kwh: readings.kwh,
      costCad: readings.costCad,
      touCode: readings.touCode,
      quality: readings.quality,
    })
    .from(readings)
    .where(and(eq(readings.sensorId, sensorId), eq(readings.granularity, "hour")))
    .orderBy(asc(readings.periodStartUtc))
    .all();
}
