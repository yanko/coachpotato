/**
 * Efergy-first coach-house statement (SPEC §4.14). The clamp's hours define the statement; the
 * Hydro One meter and bills, where they exist, upgrade hours from Estimated to Billed and add a
 * better gap-fill method, but nothing waits for them.
 *
 * - `coachHours`: the clamp's hours as UTC instants and Toronto time, joined to the meter.
 * - `fillCoachGaps`: gaps → "meter" (meter − main-house profile) or "pattern" (same hour of the
 *   week, ±4 weeks), whichever is available, per hour.
 * - `costStatement`: per month or bill period, kWh by source and TOU period, cost by provenance
 *   (billed / estimated), the estimate for billed hours, and the rate method used.
 */
import type { HourRecord } from "../quality/hourly.ts";
import type { VolumetricRates } from "../tariff/delivery.ts";
import { classifyTou, classifyUlo, type MonthRange, priceRowFor } from "../tariff/periods.ts";
import type { PeriodDefinition, Plan, PriceRow, TouPeriod, UloPeriod } from "../tariff/seeds.ts";
import { type ClockArg, deviceToInstant, instantToDeviceText, pricingParts } from "../time.ts";
import {
  type AlignedHour,
  type FixedChargeMode,
  type MeterHourFull,
  type PercentPeriod,
  percentOn,
  TOU_CODES,
  type TouCode,
} from "./coach.ts";

const TOU_OF: Record<number, TouCode> = { 1: "on", 2: "mid", 3: "off" };

export type KwhSource = "measured" | "meter" | "pattern";

export interface CoachHour {
  startUtc: string;
  /** Toronto wall time, `YYYY-MM-DD HH:00`. */
  local: string;
  /** Coach-house kWh: measured, estimated (see `source`) or null. */
  kwh: number | null;
  source: KwhSource | null;
  /** The shared meter's hour, when imported. */
  meterKwh: number | null;
  meterCostCad: number | null;
  /** The meter's TOU code for the hour, when known. */
  meterTou: TouCode | null;
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** The clamp's hours (every hour of its range, gaps included), joined to the meter by instant. */
export function coachHours(
  clamp: readonly HourRecord[],
  clock: ClockArg,
  meter: readonly MeterHourFull[] = [],
): CoachHour[] {
  const byInstant = new Map(meter.map((m) => [Date.parse(m.startUtc), m]));
  return clamp.map((h) => {
    const instant = deviceToInstant(h.deviceText, clock);
    const startUtc = new Date(instant.epochMilliseconds).toISOString();
    const m = byInstant.get(instant.epochMilliseconds);
    const counted = h.kwh !== null && h.included;
    return {
      startUtc,
      local: instantToDeviceText(instant, "local_with_dst"),
      kwh: counted ? h.kwh : null,
      source: counted ? "measured" : null,
      meterKwh: m?.kwh ?? null,
      meterCostCad: m?.costCad ?? null,
      meterTou: m?.touCode == null ? null : (TOU_OF[m.touCode] ?? null),
    };
  });
}

/** The hours the meter also has, in the shape of the meter-side analytics (main house, overlap). */
export const toAligned = (hours: readonly CoachHour[]): AlignedHour[] =>
  hours
    .filter((h) => h.meterKwh !== null)
    .map((h) => ({
      startUtc: h.startUtc,
      local: h.local,
      meterKwh: h.meterKwh as number,
      meterCostCad: h.meterCostCad,
      tou: h.meterTou,
      coachKwh: h.kwh,
      coachEstimated: h.source !== null && h.source !== "measured",
    }));

const monthAdd = (ym: string, k: number) => {
  const d = Temporal.PlainYearMonth.from(ym).add({ months: k });
  return d.toString();
};

export interface GapFillOptions {
  /** Meter method: a month needs this share of its meter hours measured to stand alone. */
  minCoverage?: number;
  /** Meter method: how far to borrow neighbouring months (± months). */
  maxWindow?: number;
  /** Pattern method: weeks either side. */
  patternWeeks?: number;
  /** Pattern method: samples needed. */
  patternMinSamples?: number;
}

/**
 * Estimate the clamp's gaps (EFC-7). Per missing hour, the best available method:
 * 1. "meter": the meter's hour minus the main house's mean for that [month, hour of day]
 *    (from hours both measured), borrowing neighbouring months when a month is thin;
 * 2. "pattern": the mean of the measured clamp hours at the same local hour of the week in the
 *    surrounding ±4 weeks.
 * An hour neither method reaches stays missing.
 */
export function fillCoachGaps(hours: readonly CoachHour[], o: GapFillOptions = {}): CoachHour[] {
  const minCoverage = o.minCoverage ?? 0.5;
  const maxWindow = o.maxWindow ?? 6;
  const weeks = o.patternWeeks ?? 4;
  const minSamples = o.patternMinSamples ?? 2;

  // Main-house profile per month and hour of day, from hours measured on both sides.
  const samples = new Map<string, { sum: number[]; n: number[]; total: number; hours: number }>();
  const meterMonthHours = new Map<string, number>();
  for (const h of hours) {
    if (h.meterKwh === null) continue;
    const ym = h.local.slice(0, 7);
    meterMonthHours.set(ym, (meterMonthHours.get(ym) ?? 0) + 1);
    if (h.source !== "measured" || h.kwh === null) continue;
    let s = samples.get(ym);
    if (!s) {
      s = { sum: Array(24).fill(0), n: Array(24).fill(0), total: 0, hours: 0 };
      samples.set(ym, s);
    }
    const hr = Number(h.local.slice(11, 13));
    const main = Math.max(0, h.meterKwh - h.kwh);
    s.sum[hr] = (s.sum[hr] as number) + main;
    s.n[hr] = (s.n[hr] as number) + 1;
    s.total += main;
    s.hours += 1;
  }
  const profiles = new Map<string, number[] | null>();
  const profileFor = (ym: string): number[] | null => {
    const cached = profiles.get(ym);
    if (cached !== undefined) return cached;
    const need = minCoverage * (meterMonthHours.get(ym) ?? 0);
    let result: number[] | null = null;
    for (let k = 0; k <= maxWindow && !result; k++) {
      const sum = Array(24).fill(0) as number[];
      const n = Array(24).fill(0) as number[];
      let total = 0;
      let count = 0;
      for (let d = -k; d <= k; d++) {
        const s = samples.get(monthAdd(ym, d));
        if (!s) continue;
        for (let h = 0; h < 24; h++) {
          sum[h] = (sum[h] as number) + (s.sum[h] as number);
          n[h] = (n[h] as number) + (s.n[h] as number);
        }
        total += s.total;
        count += s.hours;
      }
      if (count > 0 && count >= need) {
        const mean = total / count;
        result = sum.map((v, h) => ((n[h] as number) > 0 ? v / (n[h] as number) : mean));
      }
    }
    profiles.set(ym, result);
    return result;
  };

  // Measured clamp kWh by Toronto wall time, for the weekly pattern.
  const measured = new Map<string, number>();
  for (const h of hours)
    if (h.source === "measured" && h.kwh !== null) measured.set(h.local, h.kwh);
  const patternFor = (local: string): number | null => {
    const date = Temporal.PlainDate.from(local.slice(0, 10));
    const time = local.slice(10);
    let sum = 0;
    let n = 0;
    for (let w = -weeks; w <= weeks; w++) {
      if (w === 0) continue;
      const v = measured.get(`${date.add({ weeks: w }).toString()}${time}`);
      if (v === undefined) continue;
      sum += v;
      n++;
    }
    return n >= minSamples ? sum / n : null;
  };

  return hours.map((h) => {
    if (h.kwh !== null) return h;
    if (h.meterKwh !== null) {
      const p = profileFor(h.local.slice(0, 7));
      if (p) {
        const est = Math.max(0, h.meterKwh - (p[Number(h.local.slice(11, 13))] as number));
        return { ...h, kwh: round6(est), source: "meter" as const };
      }
    }
    const pat = patternFor(h.local);
    return pat === null ? h : { ...h, kwh: round6(pat), source: "pattern" as const };
  });
}

// ── Pricing ────────────────────────────────────────────────────────────────────────────

export type RateMethod = "settings" | "fit" | "table" | "none";

/** The rates an estimated hour uses on a date, and where they came from (EFC-3). */
export interface RatesOn {
  method: RateMethod;
  /** Short label, e.g. "Fit to 5 bills" or "Table R1 from 2026-01-01". */
  label: string;
  rates: VolumetricRates;
}

export interface StatementBill {
  periodStart: string;
  /** Exclusive local date. */
  periodEnd: string;
  days: number;
  kwh: number | null;
  delivery?: number;
  regulatory?: number;
}

export interface CostStatementOptions {
  /** The plan the account is billed on; estimated energy uses its prices. */
  plan: Plan;
  prices: readonly PriceRow[];
  holidays: ReadonlySet<string>;
  touPeriods?: PeriodDefinition<TouPeriod>;
  uloPeriods?: PeriodDefinition<UloPeriod>;
  summerMonths?: MonthRange;
  ratesOn: (date: string) => RatesOn;
  bills?: readonly StatementBill[];
  oer: readonly PercentPeriod[];
  hst: readonly PercentPeriod[];
  fixedCharge: { mode: FixedChargeMode; percent?: number | null };
  /** kWh share of the meter to use for the fixed charge where a row has no meter hours. */
  fallbackKwhShare?: number | null;
  by: "month" | "bill";
  from?: string;
  to?: string;
  /** Below this measured-hours share a row's kWh is marked estimated. */
  coverageThreshold?: number;
}

export type Provenance = "measured" | "estimated" | "billed";

export interface CostPart {
  kwh: number;
  energyCad: number;
  /** Energy + delivery + regulatory − OER + HST for these kWh. */
  allInCad: number;
}

export interface CostRow {
  key: string;
  from: string;
  to: string;
  days: number;
  hours: number;
  measuredHours: number;
  coverage: number;
  /** kWh provenance: measured when at least the threshold share of hours was measured. */
  kwhProvenance: Provenance;
  /** Cost provenance: billed only when every hour with kWh is billed. */
  costProvenance: Provenance;
  billedShare: number;
  kwh: number;
  kwhBySource: Record<KwhSource, number>;
  byPeriod: Record<TouCode, CostPart>;
  energyCad: number;
  deliveryCad: number;
  regulatoryCad: number;
  subtotalCad: number;
  oerCad: number;
  hstCad: number;
  usageAllInCad: number;
  /** The same hours priced the estimated way (published prices and rates). */
  estimateUsageAllInCad: number;
  /** usage all-in − estimate, for rows with billed hours; null otherwise. */
  billedMinusEstimateCad: number | null;
  /** Rate methods used, e.g. ["Bill Jan 1–Jan 31", "Table R1 from 2026-01-01"]. */
  methods: string[];
  /** The account's fixed charges for the period (before tax). */
  fixedChargeAccountCad: number;
  /** The coach house's share after tax; null when not included or the share is unknown. */
  fixedChargeCad: number | null;
  totalCad: number;
  meterKwh: number;
  /** Coach kWh ÷ meter kWh over hours both know; null without meter hours. */
  kwhShare: number | null;
  energyCostShare: number | null;
  /** Price-table dates that fell outside every row (the nearest row was used). */
  unpricedDates: string[];
}

const emptyParts = (): Record<TouCode, CostPart> => ({
  off: { kwh: 0, energyCad: 0, allInCad: 0 },
  mid: { kwh: 0, energyCad: 0, allInCad: 0 },
  on: { kwh: 0, energyCad: 0, allInCad: 0 },
});

const daysBetween = (from: string, to: string) =>
  Temporal.PlainDate.from(from).until(Temporal.PlainDate.from(to), { largestUnit: "days" }).days +
  1;

/** The price row for a plan on a date, or the nearest one (with a flag). */
function priceRowNear(plan: Plan, date: string, prices: readonly PriceRow[]) {
  const hit = priceRowFor(plan, date, prices);
  if (hit) return { row: hit, outside: false };
  const rows = prices.filter((r) => r.plan === plan);
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const prior = sorted.filter((r) => r.effectiveFrom <= date).at(-1) ?? (sorted[0] as PriceRow);
  return { row: prior, outside: true };
}

/** Coach-house cost statement rows plus a total row (key "total"). */
export function costStatement(
  hours: readonly CoachHour[],
  o: CostStatementOptions,
): { rows: CostRow[]; total: CostRow } {
  const threshold = o.coverageThreshold ?? 0.9;
  const bills = [...(o.bills ?? [])].sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  const billOf = (date: string) => bills.find((b) => b.periodStart <= date && date < b.periodEnd);
  const groupOf = (date: string): { key: string; from: string; to: string } | null => {
    if (o.by === "month") {
      const ym = date.slice(0, 7);
      const last = Temporal.PlainYearMonth.from(ym).toPlainDate({ day: 1 }).add({ months: 1 });
      return { key: ym, from: `${ym}-01`, to: last.subtract({ days: 1 }).toString() };
    }
    const b = billOf(date);
    if (!b) return null;
    const to = Temporal.PlainDate.from(b.periodEnd).subtract({ days: 1 }).toString();
    return { key: b.periodStart, from: b.periodStart, to };
  };
  const billRates = new Map<StatementBill, { delivery: number; regulatory: number } | null>();
  const billRatesOf = (b: StatementBill) => {
    if (billRates.has(b)) return billRates.get(b) ?? null;
    let r: { delivery: number; regulatory: number } | null = null;
    if (b.kwh && b.kwh > 0 && b.delivery !== undefined && b.regulatory !== undefined) {
      const fixed = o.ratesOn(b.periodStart).rates.deliveryFixedPerDay * b.days;
      r = {
        delivery: Math.max(0, ((b.delivery - fixed) / b.kwh) * 100),
        regulatory: (b.regulatory / b.kwh) * 100,
      };
    }
    billRates.set(b, r);
    return r;
  };
  const fmtBill = (b: StatementBill) => `Bill ${b.periodStart}`;

  interface Acc {
    key: string;
    from: string;
    to: string;
    hours: number;
    measuredHours: number;
    kwhHours: number;
    billedHours: number;
    kwh: number;
    bySource: Record<KwhSource, number>;
    parts: Record<TouCode, CostPart>;
    energy: number;
    delivery: number;
    regulatory: number;
    oer: number;
    hst: number;
    estimate: number;
    methods: Set<string>;
    meterKwh: number;
    knownMeterKwh: number;
    knownCoachKwh: number;
    knownMeterEnergy: number;
    knownCoachEnergy: number;
    taxFactorSum: number;
    fixedPerDaySum: number;
    unpriced: Set<string>;
  }
  const accs = new Map<string, Acc>();
  for (const h of hours) {
    const date = h.local.slice(0, 10);
    if (o.from && date < o.from) continue;
    if (o.to && date > o.to) continue;
    const g = groupOf(date);
    if (!g) continue;
    let acc = accs.get(g.key);
    if (!acc) {
      acc = {
        ...g,
        hours: 0,
        measuredHours: 0,
        kwhHours: 0,
        billedHours: 0,
        kwh: 0,
        bySource: { measured: 0, meter: 0, pattern: 0 },
        parts: emptyParts(),
        energy: 0,
        delivery: 0,
        regulatory: 0,
        oer: 0,
        hst: 0,
        estimate: 0,
        methods: new Set(),
        meterKwh: 0,
        knownMeterKwh: 0,
        knownCoachKwh: 0,
        knownMeterEnergy: 0,
        knownCoachEnergy: 0,
        taxFactorSum: 0,
        fixedPerDaySum: 0,
        unpriced: new Set(),
      };
      accs.set(g.key, acc);
    }
    acc.hours++;
    const rates = o.ratesOn(date);
    acc.fixedPerDaySum += rates.rates.deliveryFixedPerDay;
    const oerRate = percentOn(o.oer, date);
    const hstRate = percentOn(o.hst, date);
    const tax = 1 - oerRate + hstRate;
    acc.taxFactorSum += tax;
    if (h.meterKwh !== null) acc.meterKwh += h.meterKwh;
    if (h.kwh === null || h.source === null) continue;
    const kwh = h.kwh;
    acc.kwhHours++;
    if (h.source === "measured") acc.measuredHours++;
    acc.bySource[h.source] += kwh;
    acc.kwh += kwh;

    // The estimate: published price for the account's plan and period, rates by method.
    const parts = pricingParts(h.local, "local_with_dst");
    const touPeriod = classifyTou(parts, o.holidays, o.touPeriods, o.summerMonths);
    const near = priceRowNear(o.plan, date, o.prices);
    let estPrice = 0;
    if (near) {
      if (near.outside) acc.unpriced.add(date);
      const p = near.row.prices as Record<string, number | null>;
      const period =
        o.plan === "tou"
          ? touPeriod
          : o.plan === "ulo"
            ? classifyUlo(parts, o.holidays, o.uloPeriods, o.summerMonths)
            : "tier1";
      const cents = p[period];
      if (cents === null || cents === undefined) acc.unpriced.add(date);
      estPrice = (cents ?? 0) / 100;
    } else acc.unpriced.add(date);
    const estEnergy = kwh * estPrice;
    const estSub =
      estEnergy * (1 + rates.rates.lineLossShare) +
      (kwh * rates.rates.deliveryCentsPerKwh) / 100 +
      (kwh * rates.rates.regulatoryCentsPerKwh) / 100;
    acc.estimate += estSub * tax;

    // Billed when a bill covers the date and the meter priced the hour.
    const bill = billOf(date);
    const br = bill ? billRatesOf(bill) : null;
    const billed =
      bill !== undefined && br !== null && h.meterCostCad !== null && (h.meterKwh ?? 0) > 0;
    let e: number;
    let d: number;
    let r: number;
    if (billed) {
      e = kwh * ((h.meterCostCad as number) / (h.meterKwh as number));
      d = (kwh * br.delivery) / 100;
      r = (kwh * br.regulatory) / 100;
      acc.billedHours++;
      acc.methods.add(fmtBill(bill));
    } else {
      e = estEnergy;
      d = estEnergy * rates.rates.lineLossShare + (kwh * rates.rates.deliveryCentsPerKwh) / 100;
      r = (kwh * rates.rates.regulatoryCentsPerKwh) / 100;
      acc.methods.add(rates.label);
    }
    const sub = e + d + r;
    acc.energy += e;
    acc.delivery += d;
    acc.regulatory += r;
    acc.oer -= sub * oerRate;
    acc.hst += sub * hstRate;
    const tou = h.meterTou ?? touPeriod;
    const part = acc.parts[tou];
    part.kwh += kwh;
    part.energyCad += e;
    part.allInCad += sub * tax;
    if (h.meterKwh !== null) {
      acc.knownMeterKwh += h.meterKwh;
      acc.knownCoachKwh += kwh;
      if (h.meterCostCad !== null) {
        acc.knownMeterEnergy += h.meterCostCad;
        acc.knownCoachEnergy += e;
      }
    }
  }

  const finish = (acc: Acc): CostRow => {
    const from = o.from && o.from > acc.from ? o.from : acc.from;
    const to = o.to && o.to < acc.to ? o.to : acc.to;
    const days = daysBetween(from, to);
    const fixedPerDay = acc.hours ? acc.fixedPerDaySum / acc.hours : 0;
    const fixedAccount = fixedPerDay * days;
    const taxFactor = acc.hours ? acc.taxFactorSum / acc.hours : 1;
    const share = acc.knownMeterKwh ? acc.knownCoachKwh / acc.knownMeterKwh : null;
    const m = o.fixedCharge.mode;
    const kwhShare = share ?? o.fallbackKwhShare ?? null;
    const fixedShare =
      m === "kwh_share"
        ? kwhShare
        : m === "half"
          ? 0.5
          : m === "fixed_percent"
            ? (o.fixedCharge.percent ?? 0) / 100
            : null;
    const fixedChargeCad = fixedShare === null ? null : fixedAccount * fixedShare * taxFactor;
    const subtotal = acc.energy + acc.delivery + acc.regulatory;
    const usage = subtotal + acc.oer + acc.hst;
    const coverage = acc.hours ? acc.measuredHours / acc.hours : 0;
    const billedShare = acc.kwhHours ? acc.billedHours / acc.kwhHours : 0;
    return {
      key: acc.key,
      from,
      to,
      days,
      hours: acc.hours,
      measuredHours: acc.measuredHours,
      coverage,
      kwhProvenance: coverage >= threshold ? "measured" : "estimated",
      costProvenance: acc.kwhHours > 0 && billedShare === 1 ? "billed" : "estimated",
      billedShare,
      kwh: acc.kwh,
      kwhBySource: acc.bySource,
      byPeriod: acc.parts,
      energyCad: acc.energy,
      deliveryCad: acc.delivery,
      regulatoryCad: acc.regulatory,
      subtotalCad: subtotal,
      oerCad: acc.oer,
      hstCad: acc.hst,
      usageAllInCad: usage,
      estimateUsageAllInCad: acc.estimate,
      billedMinusEstimateCad: acc.billedHours ? usage - acc.estimate : null,
      methods: [...acc.methods].sort(),
      fixedChargeAccountCad: m === "none" ? 0 : fixedAccount,
      fixedChargeCad,
      totalCad: usage + (fixedChargeCad ?? 0),
      meterKwh: acc.meterKwh,
      kwhShare: share,
      energyCostShare: acc.knownMeterEnergy ? acc.knownCoachEnergy / acc.knownMeterEnergy : null,
      unpricedDates: [...acc.unpriced].sort(),
    };
  };

  const list = [...accs.values()].sort((a, b) => a.key.localeCompare(b.key));
  const rows = list.map(finish);
  return { rows, total: totalOf(rows, threshold, list, o.fixedCharge.mode) };
}

function totalOf(
  rows: readonly CostRow[],
  threshold: number,
  accs: readonly {
    knownMeterKwh: number;
    knownCoachKwh: number;
    knownMeterEnergy: number;
    knownCoachEnergy: number;
    kwhHours: number;
    billedHours: number;
  }[],
  mode: FixedChargeMode,
): CostRow {
  const t: CostRow = {
    key: "total",
    from: rows[0]?.from ?? "",
    to: rows.at(-1)?.to ?? "",
    days: 0,
    hours: 0,
    measuredHours: 0,
    coverage: 0,
    kwhProvenance: "measured",
    costProvenance: "estimated",
    billedShare: 0,
    kwh: 0,
    kwhBySource: { measured: 0, meter: 0, pattern: 0 },
    byPeriod: emptyParts(),
    energyCad: 0,
    deliveryCad: 0,
    regulatoryCad: 0,
    subtotalCad: 0,
    oerCad: 0,
    hstCad: 0,
    usageAllInCad: 0,
    estimateUsageAllInCad: 0,
    billedMinusEstimateCad: null,
    methods: [...new Set(rows.flatMap((r) => r.methods))].sort(),
    fixedChargeAccountCad: 0,
    fixedChargeCad: mode === "not_included" || mode === "none" ? null : 0,
    totalCad: 0,
    meterKwh: 0,
    kwhShare: null,
    energyCostShare: null,
    unpricedDates: [...new Set(rows.flatMap((r) => r.unpricedDates))].sort(),
  };
  const SUMS = [
    "days",
    "hours",
    "measuredHours",
    "kwh",
    "energyCad",
    "deliveryCad",
    "regulatoryCad",
    "subtotalCad",
    "oerCad",
    "hstCad",
    "usageAllInCad",
    "estimateUsageAllInCad",
    "fixedChargeAccountCad",
    "totalCad",
    "meterKwh",
  ] as const;
  for (const r of rows) {
    for (const k of SUMS) t[k] += r[k];
    for (const s of ["measured", "meter", "pattern"] as const) t.kwhBySource[s] += r.kwhBySource[s];
    for (const k of TOU_CODES) {
      t.byPeriod[k].kwh += r.byPeriod[k].kwh;
      t.byPeriod[k].energyCad += r.byPeriod[k].energyCad;
      t.byPeriod[k].allInCad += r.byPeriod[k].allInCad;
    }
    if (r.fixedChargeCad !== null && t.fixedChargeCad !== null)
      t.fixedChargeCad += r.fixedChargeCad;
    if (r.billedMinusEstimateCad !== null)
      t.billedMinusEstimateCad = (t.billedMinusEstimateCad ?? 0) + r.billedMinusEstimateCad;
  }
  // A share-based fixed charge with an unknown share in some row leaves the total unknown.
  if (mode === "kwh_share" && rows.some((r) => r.fixedChargeCad === null)) t.fixedChargeCad = null;
  t.coverage = t.hours ? t.measuredHours / t.hours : 0;
  t.kwhProvenance = t.coverage >= threshold ? "measured" : "estimated";
  const kwhHours = accs.reduce((s, a) => s + a.kwhHours, 0);
  const billedHours = accs.reduce((s, a) => s + a.billedHours, 0);
  t.billedShare = kwhHours ? billedHours / kwhHours : 0;
  t.costProvenance = kwhHours > 0 && billedHours === kwhHours ? "billed" : "estimated";
  const km = accs.reduce((s, a) => s + a.knownMeterKwh, 0);
  const kc = accs.reduce((s, a) => s + a.knownCoachKwh, 0);
  const em = accs.reduce((s, a) => s + a.knownMeterEnergy, 0);
  const ec = accs.reduce((s, a) => s + a.knownCoachEnergy, 0);
  t.kwhShare = km ? kc / km : null;
  t.energyCostShare = em ? ec / em : null;
  return t;
}

/** Re-export so callers can type the parts without reaching into coach.ts. */
export type { TouCode };
