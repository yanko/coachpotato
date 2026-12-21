/**
 * The coach-house statement as configured (SPEC §4.14, Efergy-first): the clamp's hours define
 * it; the shared meter and its bills, where imported, upgrade hours to Billed and add the meter
 * gap-fill method. Rates for estimated hours: Settings → fit to ≥ 3 bills → the published
 * delivery table. Used by the coach route, the Excel export and the import "moved" summary.
 */
import {
  clockOf,
  coachHours,
  costStatement,
  coverageWarnings,
  deriveDeliveryRates,
  fillCoachGaps,
  mainHouseSeries,
  overlapSummary,
  type RatesOn,
  rowOn,
  tableRates,
  toAligned,
} from "@coachpotato/core";
import type { Db } from "./db/index.ts";
import { sensorSettings } from "./ingest/derive.ts";
import { loadCleaned, loadMeterHours, meterSensor, pickSensor } from "./load.ts";
import { loadBills } from "./routes/bills.ts";
import { getSetting, holidaysFor, tariffConfig } from "./settings.ts";

export interface CoachQuery {
  sensor?: number;
  by?: "month" | "bill";
  from?: string;
  to?: string;
  /** Override the `coach.gapEstimation` setting. */
  estimate?: boolean;
  /** Override the `coach.fixedCharge` setting (tenant statements, TS-6). */
  fixedCharge?: {
    mode: "not_included" | "kwh_share" | "half" | "fixed_percent" | "none";
    percent?: number | null;
  };
  /** Also return kWh per day for `from`…`to` (tenant statements, TS-2): the same hours. */
  daily?: boolean;
}

/** kWh per local day from `from` to `to`; null when no hour of the day has a reading. */
function dailyKwh(
  hours: readonly { local: string; kwh: number | null; source: string | null }[],
  from: string,
  to: string,
) {
  const byDay = new Map<string, { kwh: number; estimated: boolean }>();
  for (const h of hours) {
    const date = h.local.slice(0, 10);
    if (date < from || date > to || h.kwh === null) continue;
    const d = byDay.get(date) ?? { kwh: 0, estimated: false };
    d.kwh += h.kwh;
    if (h.source !== "measured") d.estimated = true;
    byDay.set(date, d);
  }
  const out: { date: string; kwh: number | null; estimated: boolean }[] = [];
  const end = Temporal.PlainDate.from(to);
  for (
    let d = Temporal.PlainDate.from(from);
    Temporal.PlainDate.compare(d, end) <= 0;
    d = d.add({ days: 1 })
  ) {
    const hit = byDay.get(d.toString());
    out.push({ date: d.toString(), kwh: hit ? hit.kwh : null, estimated: hit?.estimated ?? false });
  }
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The rates an estimated hour uses on each date, with the method's label (EFC-3). */
export function rateModel(db: Db, bills: ReturnType<typeof loadBills>) {
  const configured = getSetting(db, "coach.rates");
  const derived = deriveDeliveryRates(
    bills.map((b) => ({
      days: b.days,
      kwh: b.kwh,
      delivery: b.components.delivery,
      regulatory: b.components.regulatory,
    })),
  );
  const rateClass = getSetting(db, "delivery.rateClass");
  const table = getSetting(db, "delivery.rates").filter((r) => r.rateClass === rateClass);
  const cache = new Map<string, RatesOn>();
  const zero = { deliveryFixedPerDay: 0, deliveryCentsPerKwh: 0, regulatoryCentsPerKwh: 0 };
  const ratesOn = (date: string): RatesOn => {
    if (configured)
      return {
        method: "settings",
        label: "Rates from Settings",
        rates: { ...configured, lineLossShare: 0 },
      };
    if (derived)
      return {
        method: "fit",
        label: `Fit to ${derived.bills} bills`,
        rates: {
          deliveryFixedPerDay: derived.deliveryFixedPerDay,
          deliveryCentsPerKwh: derived.deliveryCentsPerKwh,
          regulatoryCentsPerKwh: derived.regulatoryCentsPerKwh,
          lineLossShare: 0,
        },
      };
    const hit = cache.get(date);
    if (hit) return hit;
    const found = rowOn(table, date);
    const rates = found ? tableRates(found.row) : null;
    const r: RatesOn = rates
      ? {
          method: "table",
          label: `Table ${rateClass} from ${(found as NonNullable<typeof found>).row.effectiveFrom}`,
          rates,
        }
      : {
          method: "none",
          label: `No ${rateClass} delivery rates`,
          rates: { ...zero, lineLossShare: 0 },
        };
    cache.set(date, r);
    return r;
  };
  return {
    ratesOn,
    method: configured ? ("settings" as const) : derived ? ("fit" as const) : ("table" as const),
    configured,
    derived,
    rateClass,
    table,
  };
}

export function coachReport(db: Db, q: CoachQuery = {}) {
  const clamp = pickSensor(db, q.sensor);
  if (clamp?.kind !== "ct") return { available: false as const, reason: "No clamp sensor yet." };
  const settings = sensorSettings(clamp.settingsJson);
  if (settings.role !== "sub_unit")
    return {
      available: false as const,
      reason: "The clamp is set up as the whole home, not a sub-unit.",
    };

  const meter = meterSensor(db);
  const clock = clockOf(settings);
  const meterHours = meter ? loadMeterHours(db, meter.id) : [];
  const base = coachHours(loadCleaned(db, clamp.id), clock, meterHours);
  const estimate = q.estimate ?? getSetting(db, "coach.gapEstimation");
  const hours = estimate ? fillCoachGaps(base) : base;
  const aligned = toAligned(base);
  const overlap = overlapSummary(aligned);

  const bills = meter ? loadBills(db, meter.id) : [];
  const model = rateModel(db, bills);
  const t = tariffConfig(db);
  const first = hours[0]?.local.slice(0, 10) ?? null;
  const last = hours.at(-1)?.local.slice(0, 10) ?? null;
  const years: [number, number] = [
    Number(first?.slice(0, 4) ?? new Date().getFullYear()),
    Number(last?.slice(0, 4) ?? new Date().getFullYear()) + 1,
  ];
  const plan = getSetting(db, "account.plan");
  const fixedCharge = q.fixedCharge ?? getSetting(db, "coach.fixedCharge");
  const by = q.by === "bill" && bills.length ? "bill" : "month";
  const cost = t.costOptions(years);
  const statement = costStatement(hours, {
    plan,
    prices: t.prices,
    holidays: holidaysFor(db, years[0], years[1]),
    touPeriods: cost.touPeriods,
    uloPeriods: cost.uloPeriods,
    summerMonths: cost.summerMonths,
    ratesOn: model.ratesOn,
    bills: bills.map((b) => ({
      periodStart: b.periodStart,
      periodEnd: b.periodEnd,
      days: b.days,
      kwh: b.kwh,
      delivery: b.components.delivery,
      regulatory: b.components.regulatory,
    })),
    oer: getSetting(db, "tariff.oer"),
    hst: getSetting(db, "tariff.hst"),
    fixedCharge,
    fallbackKwhShare: overlap.kwhShare,
    by,
    from: q.from,
    to: q.to,
  });

  // The days that have coach-house kWh inside the statement's span (its rows are whole
  // months or bill periods; the header shows the data itself).
  const withData = hours.filter(
    (h) =>
      h.kwh !== null &&
      (!statement.total.from || h.local.slice(0, 10) >= statement.total.from) &&
      (!statement.total.to || h.local.slice(0, 10) <= statement.total.to),
  );
  const dataRange =
    withData.length > 0
      ? {
          from: (withData[0] as (typeof withData)[number]).local.slice(0, 10),
          to: (withData.at(-1) as (typeof withData)[number]).local.slice(0, 10),
        }
      : null;

  // EFC-5: dates the tables don't cover (the nearest row was used).
  const warnings: string[] = [];
  const from = statement.total.from || first;
  const to = statement.total.to || last;
  if (from && to) {
    if (model.method === "table" && statement.total.billedShare < 1)
      warnings.push(
        ...coverageWarnings(model.table, from, to, `Delivery rates (${model.rateClass})`),
      );
    if (!model.table.length && model.method === "table")
      warnings.push(`No ${model.rateClass} delivery rates — add them in Settings → Delivery rates`);
    const unpriced = statement.total.unpricedDates;
    if (unpriced.length)
      warnings.push(
        `Energy prices (${plan.toUpperCase()}) for ${unpriced[0]}${unpriced.length > 1 ? ` – ${unpriced.at(-1)}` : ""} not set — check oeb.ca; the nearest prices were used`,
      );
  }

  // Main house vs coach house per month (needs the meter).
  const main = mainHouseSeries(toAligned(hours));
  const monthly = new Map<
    string,
    {
      month: string;
      meterKwh: number;
      coachKwh: number;
      mainKwh: number;
      estimatedKwh: number;
      unknownHours: number;
    }
  >();
  const byUtc = new Map(hours.map((h) => [h.startUtc, h]));
  for (const mh of main) {
    const month = mh.local.slice(0, 7);
    let m = monthly.get(month);
    if (!m) {
      m = { month, meterKwh: 0, coachKwh: 0, mainKwh: 0, estimatedKwh: 0, unknownHours: 0 };
      monthly.set(month, m);
    }
    const h = byUtc.get(mh.startUtc);
    m.meterKwh += h?.meterKwh ?? 0;
    if (!h || h.kwh === null || mh.kwh === null) {
      m.unknownHours++;
      continue;
    }
    m.coachKwh += h.kwh;
    m.mainKwh += mh.kwh;
    if (h.source !== "measured") m.estimatedKwh += h.kwh;
  }

  return {
    available: true as const,
    clamp: { id: clamp.id, name: clamp.name },
    meter: meter ? { id: meter.id, name: meter.name } : null,
    clock,
    estimate,
    by,
    billsAvailable: bills.length > 0,
    dataRange,
    plan,
    fixedCharge,
    rateMethod: model.method,
    rateClass: model.rateClass,
    rates: model.configured ?? model.derived,
    ratesSource: model.configured
      ? ("settings" as const)
      : model.derived
        ? ("bills" as const)
        : ("table" as const),
    derivedRates: model.derived,
    overlap,
    warnings,
    mainHouse: meter
      ? {
          negativeResidualHours: main.filter((m) => m.negativeResidual).length,
          monthly: [...monthly.values()].sort((a, b) => a.month.localeCompare(b.month)),
        }
      : null,
    statement,
    daily: q.daily && q.from && q.to ? dailyKwh(hours, q.from, q.to) : null,
  };
}

export type CoachReport = ReturnType<typeof coachReport>;

/** "Nov 2026" from "2026-11". */
export const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
