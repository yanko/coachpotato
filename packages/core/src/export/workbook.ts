/**
 * Excel export (SPEC ING-9): a chosen date range and layer as an .xlsx with the sheets Hourly
 * (the old spreadsheet's `Sense` layout, priced correctly, plus quality, counted and override
 * columns), Rates, Monthly, Plans and Data Quality. Every value is computed here, by the same
 * functions the API uses; the workbook holds values only, no formulas.
 * Phase 6 adds Bill and Coach-house statement sheets.
 */

import ExcelJS from "exceljs";
import { TOU_CODES } from "../analytics/coach.ts";
import type { Layer, Override } from "../analytics/layers.ts";
import { type PlanComparison, planComparison } from "../analytics/plans.ts";
import { groupClass } from "../analytics/series.ts";
import type { CostRow } from "../analytics/statement.ts";
import type { HourRecord } from "../quality/hourly.ts";
import { type EnergyCostOptions, energyCost, type PricedHour } from "../tariff/cost.ts";
import { classifyTou, seasonOf } from "../tariff/periods.ts";
import { type PriceRow, RPP_PRICE_SEEDS, SUMMER_MONTHS, TOU_PERIODS } from "../tariff/seeds.ts";
import { clockLabel, pricingParts } from "../time.ts";

export const TOU_LABEL: Record<string, string> = {
  off: "Off-Peak",
  mid: "Mid-Peak",
  on: "On-Peak",
  ultra_low: "Ultra-Low",
};

export interface ExportIssue {
  kind: string;
  start: string;
  end: string;
  hours: number;
  kwhAffected: number;
  excluded: boolean;
  detail: string | null;
}

export interface ExportOverride extends Override {
  reason: string;
  createdBy: string;
  createdAt: string;
}

export interface ExportInput {
  sensorName: string;
  layer: Layer;
  /** Inclusive device-hour range. */
  from: string;
  to: string;
  /** The layer's hours (applyLayer); filtered to the range here. */
  hours: readonly HourRecord[];
  costOptions: Omit<EnergyCostOptions, "from" | "to">;
  threshold?: number;
  issues: readonly ExportIssue[];
  overrides: readonly ExportOverride[];
  generatedAt: string;
  appVersion: string;
}

export interface HourlyRow {
  dateTime: string;
  kwh: number | null;
  summer: boolean;
  weekday: boolean;
  pricing: string;
  /** $/kWh (TOU), null when unpriced or not counted. */
  costPerKwh: number | null;
  hourlyCost: number | null;
  quality: string;
  counted: boolean;
  override: string;
}

export interface RateRow {
  plan: string;
  period: string;
  centsPerKwh: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  verified: boolean;
  source: string;
}

export interface ExportTables {
  /** Coach-house statement rows plus the total (a sub-unit on a shared meter), if available. */
  coach?: { rows: CostRow[]; total: CostRow; note: string };
  hourly: HourlyRow[];
  rates: RateRow[];
  comparison: PlanComparison;
  issues: ExportIssue[];
  overrides: ExportOverride[];
  meta: [string, string][];
}

const overlaps = (r: PriceRow, from: string, to: string) =>
  r.effectiveFrom <= to && (r.effectiveTo === null || r.effectiveTo >= from);

/** The tables of the workbook, all computed values (tested against the API totals). */
export function exportTables(input: ExportInput): ExportTables {
  const sel = input.hours.filter((r) => r.deviceText >= input.from && r.deviceText <= input.to);
  const opts = input.costOptions;
  const priced = new Map<string, PricedHour>();
  energyCost(sel, opts, (h) => priced.set(h.deviceText, h));
  const summer = opts.summerMonths ?? SUMMER_MONTHS;

  const hourly: HourlyRow[] = sel.map((r) => {
    const p = priced.get(r.deviceText);
    const parts = pricingParts(r.deviceText, opts.clockMode);
    const period =
      p?.touPeriod ?? classifyTou(parts, opts.holidays, opts.touPeriods ?? TOU_PERIODS, summer);
    const weekendOrHoliday =
      p?.weekendOrHoliday ?? (parts.dayOfWeek >= 6 || opts.holidays.has(parts.date));
    const price = p ? p.touPrice : null;
    const ov = r.adj
      ? (input.overrides
          .filter((o) => r.deviceText >= o.from && r.deviceText <= o.to && o.op === r.adj)
          .map((o) => `#${o.id} ${o.op}${o.value === null ? "" : ` ${o.value}`}: ${o.reason}`)
          .at(-1) ?? r.adj)
      : "";
    return {
      dateTime: r.deviceText,
      kwh: r.kwh,
      summer: seasonOf(parts.month, summer) === "summer",
      weekday: !weekendOrHoliday,
      pricing: TOU_LABEL[period] ?? period,
      costPerKwh: price === null ? null : price / 100,
      hourlyCost: p && price !== null ? (p.kwh * price) / 100 : null,
      quality: r.orig && r.orig !== r.cls ? `${r.cls} (was ${r.orig})` : r.cls,
      counted: p !== undefined,
      override: ov,
    };
  });

  const pricingFrom = opts.pricesAsOf ?? input.from.slice(0, 10);
  const pricingTo = opts.pricesAsOf ?? input.to.slice(0, 10);
  const rates: RateRow[] = (opts.prices ?? RPP_PRICE_SEEDS)
    .filter((r) => overlaps(r, pricingFrom, pricingTo))
    .flatMap((r) =>
      Object.entries(r.prices).map(([period, cents]) => ({
        plan: r.plan,
        period,
        centsPerKwh: cents as number | null,
        effectiveFrom: r.effectiveFrom,
        effectiveTo: r.effectiveTo,
        verified: r.verified,
        source: r.source,
      })),
    );

  const comparison = planComparison(sel, {
    ...opts,
    ...(input.threshold === undefined ? {} : { threshold: input.threshold }),
  });
  const issues = input.issues.filter((i) => i.end >= input.from && i.start <= input.to);
  const overrides = input.overrides.filter((o) => o.to >= input.from && o.from <= input.to);
  const meta: [string, string][] = [
    ["Sensor", input.sensorName],
    ["Range (device time)", `${input.from} – ${input.to}`],
    ["Layer", input.layer],
    [
      "Basis",
      comparison.basis === "measured"
        ? "Measured (counted hours)"
        : "Cleaned (incl. suspect edges)",
    ],
    [
      "Prices",
      opts.pricesAsOf
        ? `All hours at prices from ${opts.pricesAsOf}`
        : "Prices in effect at the time",
    ],
    ["Clock mode", clockLabel(opts.clockMode)],
    ["Complete month", `≥ ${Math.round(comparison.threshold * 100)} % of hours counted`],
    ["Generated", `${input.generatedAt} by Coach Potato ${input.appVersion}`],
    [
      "Scope",
      "Energy (commodity) charges only; delivery, regulatory, OER and HST are not included",
    ],
  ];
  return { hourly, rates, comparison, issues, overrides, meta };
}

const PLAN_NAME: Record<string, string> = {
  tou: "Time-of-use",
  ulo: "Ultra-low overnight",
  tiered: "Tiered",
};
const KWH = "#,##0.00";
const CAD = '"$"#,##0.00';
const CAD4 = '"$"#,##0.0000';
const PCT = "0.0%";

interface Col {
  header: string;
  width: number;
  fmt?: string;
}

function addSheet(wb: ExcelJS.Workbook, name: string, cols: Col[], rows: unknown[][]) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = cols.map((c) => ({
    header: c.header,
    width: c.width,
    style: c.fmt ? { numFmt: c.fmt } : {},
  }));
  ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow(r);
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return ws;
}

/** Device text "YYYY-MM-DD HH:MM" → an Excel date-time with the same wall-clock value. */
const excelDate = (t: string) => new Date(`${t.replace(" ", "T")}:00Z`);
const dollars = (cents: number) => cents / 100;

export async function writeWorkbook(t: ExportTables): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Coach Potato";
  const c = t.comparison;

  addSheet(
    wb,
    "Hourly",
    [
      { header: "DateTime", width: 18, fmt: "yyyy-mm-dd hh:mm" },
      { header: "kWh", width: 9, fmt: KWH },
      { header: "Summer", width: 8 },
      { header: "Weekday", width: 9 },
      { header: "Pricing", width: 10 },
      { header: "Elect Cost/kWh", width: 15, fmt: CAD4 },
      { header: "Hourly Cost", width: 12, fmt: CAD4 },
      { header: "Quality", width: 22 },
      { header: "Counted", width: 9 },
      { header: "Override", width: 40 },
    ],
    t.hourly.map((h) => [
      excelDate(h.dateTime),
      h.kwh,
      h.summer,
      h.weekday,
      h.pricing,
      h.costPerKwh,
      h.hourlyCost,
      h.quality,
      h.counted ? "Yes" : "No",
      h.override || null,
    ]),
  );

  addSheet(
    wb,
    "Rates",
    [
      { header: "Plan", width: 20 },
      { header: "Period", width: 11 },
      { header: "¢/kWh", width: 8, fmt: "0.0" },
      { header: "Effective from", width: 14 },
      { header: "Effective to", width: 14 },
      { header: "Verified", width: 9 },
      { header: "Source", width: 60 },
    ],
    t.rates.map((r) => [
      PLAN_NAME[r.plan] ?? r.plan,
      TOU_LABEL[r.period] ?? r.period,
      r.centsPerKwh,
      r.effectiveFrom,
      r.effectiveTo ?? "open",
      r.verified ? "Yes" : "No",
      r.source,
    ]),
  );

  addSheet(
    wb,
    "Monthly",
    [
      { header: "Month", width: 9 },
      { header: "kWh", width: 10, fmt: KWH },
      { header: "Coverage", width: 10, fmt: PCT },
      { header: "Incomplete", width: 11 },
      { header: "TOU $", width: 11, fmt: CAD },
      { header: "ULO $", width: 11, fmt: CAD },
      { header: "Tiered $", width: 11, fmt: CAD },
      { header: "Cheapest", width: 20 },
      { header: "Off-peak kWh", width: 13, fmt: KWH },
      { header: "Mid-peak kWh", width: 13, fmt: KWH },
      { header: "On-peak kWh", width: 13, fmt: KWH },
      { header: "Off-peak %", width: 11, fmt: PCT },
      { header: "Mid-peak %", width: 11, fmt: PCT },
      { header: "On-peak %", width: 11, fmt: PCT },
    ],
    c.months.map((m) => [
      m.month,
      m.kwh,
      m.coverage,
      m.incomplete ? "Yes" : "No",
      dollars(m.tou),
      dollars(m.ulo),
      dollars(m.tiered),
      m.cheapest ? PLAN_NAME[m.cheapest] : null,
      m.touKwh.off,
      m.touKwh.mid,
      m.touKwh.on,
      m.kwh ? m.touKwh.off / m.kwh : null,
      m.kwh ? m.touKwh.mid / m.kwh : null,
      m.kwh ? m.touKwh.on / m.kwh : null,
    ]),
  );

  const plans = addSheet(
    wb,
    "Plans",
    [
      { header: "Plan", width: 20 },
      { header: "All months $", width: 13, fmt: CAD },
      { header: "Complete months $", width: 18, fmt: CAD },
      { header: "Complete months", width: 16 },
      { header: "Complete-month kWh", width: 19, fmt: KWH },
      { header: "Cheapest", width: 10 },
      { header: "Unpriced kWh", width: 13, fmt: KWH },
    ],
    (["tou", "ulo", "tiered"] as const).map((p) => [
      PLAN_NAME[p],
      dollars(c.all[p]),
      dollars(c.complete[p]),
      c.complete.months,
      c.complete.kwh,
      c.cheapest === p ? "Yes" : "No",
      c.unpricedKwh[p],
    ]),
  );
  // Parameters below the table (outside the filter range), so the sheet explains itself.
  plans.addRow([]);
  plans.addRow(["Tiered with unscaled thresholds", dollars(c.tieredUnscaled)]).getCell(2).numFmt =
    CAD;
  for (const [k, v] of t.meta) plans.addRow([k, v]);

  addSheet(
    wb,
    "Data Quality",
    [
      { header: "Class", width: 10 },
      { header: "Kind", width: 14 },
      { header: "Start", width: 17 },
      { header: "End", width: 17 },
      { header: "Hours", width: 7 },
      { header: "kWh affected", width: 13, fmt: KWH },
      { header: "In totals", width: 10 },
      { header: "Detail", width: 60 },
    ],
    [
      ...t.issues.map((i) => [
        groupClass(i.kind),
        i.kind,
        i.start,
        i.end,
        i.hours,
        i.kind === "gap" ? null : i.kwhAffected,
        i.excluded ? "Excluded" : "Counted",
        i.detail,
      ]),
      ...t.overrides.map((o) => [
        "override",
        o.op,
        o.from,
        o.to,
        null,
        null,
        o.op === "exclude" ? "Excluded" : "Changed",
        `#${o.id}${o.value === null ? "" : ` value ${o.value}`}: ${o.reason} (${o.createdBy}, ${o.createdAt})`,
      ]),
    ],
  );

  if (t.coach) {
    const label = { measured: "Measured", estimated: "Estimated", billed: "Billed" } as const;
    const row = (r: CostRow) => [
      r.key === "total" ? "Total" : r.key,
      r.from,
      r.to,
      r.days,
      r.kwh,
      r.kwhBySource.meter + r.kwhBySource.pattern,
      r.coverage,
      label[r.kwhProvenance],
      label[r.costProvenance],
      r.methods.join("; "),
      ...TOU_CODES.flatMap((k) => [r.byPeriod[k].kwh, r.byPeriod[k].allInCad]),
      r.energyCad,
      r.deliveryCad,
      r.regulatoryCad,
      r.oerCad,
      r.hstCad,
      r.usageAllInCad,
      r.billedMinusEstimateCad === null ? null : r.estimateUsageAllInCad,
      r.billedMinusEstimateCad,
      r.fixedChargeAccountCad,
      r.fixedChargeCad,
      r.totalCad,
      r.meterKwh,
      r.kwhShare,
      r.energyCostShare,
    ];
    const ws = addSheet(
      wb,
      "Coach-house",
      [
        { header: "Period", width: 12 },
        { header: "From", width: 11 },
        { header: "To", width: 11 },
        { header: "Days", width: 6 },
        { header: "Coach kWh", width: 11, fmt: KWH },
        { header: "Estimated kWh", width: 13, fmt: KWH },
        { header: "Clamp coverage", width: 14, fmt: PCT },
        { header: "kWh", width: 10 },
        { header: "Cost", width: 10 },
        { header: "Rates", width: 30 },
        { header: "Off-peak kWh", width: 12, fmt: KWH },
        { header: "Off-peak $ all-in", width: 15, fmt: CAD },
        { header: "Mid-peak kWh", width: 12, fmt: KWH },
        { header: "Mid-peak $ all-in", width: 15, fmt: CAD },
        { header: "On-peak kWh", width: 12, fmt: KWH },
        { header: "On-peak $ all-in", width: 15, fmt: CAD },
        { header: "Energy $", width: 10, fmt: CAD },
        { header: "Delivery (volumetric) $", width: 20, fmt: CAD },
        { header: "Regulatory $", width: 12, fmt: CAD },
        { header: "OER $", width: 10, fmt: CAD },
        { header: "HST $", width: 10, fmt: CAD },
        { header: "Usage all-in $", width: 14, fmt: CAD },
        { header: "Estimate $ (billed rows)", width: 20, fmt: CAD },
        { header: "Billed − estimate $", width: 18, fmt: CAD },
        { header: "Account fixed charge $", width: 20, fmt: CAD },
        { header: "Coach share of fixed $", width: 20, fmt: CAD },
        { header: "Total $", width: 10, fmt: CAD },
        { header: "Meter kWh", width: 11, fmt: KWH },
        { header: "kWh share", width: 10, fmt: PCT },
        { header: "Energy cost share", width: 15, fmt: PCT },
      ],
      [...t.coach.rows.map(row), row(t.coach.total)],
    );
    ws.getRow(t.coach.rows.length + 2).font = { bold: true };
    ws.addRow([]);
    ws.addRow([t.coach.note]);
  }

  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}
