/**
 * Coach house on a shared meter (SPEC §4.5): the utility meter measures main house + coach
 * house, the clamp measures the coach house only. Everything is joined by UTC instant, with
 * Toronto local time for months, hours of day and bill periods.
 *
 * - `alignClampToMeter`: one row per meter hour with the clamp's counted kWh (or null).
 * - `mainHouseSeries`: main = meter − coach, negatives clipped to 0 and flagged.
 * - `estimateCoachGaps` (opt-in): coach = max(0, meter − main-house profile[month, hour]).
 * - `deriveDeliveryRates`: delivery ≈ $/day + ¢/kWh and regulatory ≈ ¢/kWh from the bills.
 * - `coachStatement`: per month or bill period, kWh and cost by off/mid/on at the utility's own
 *   hourly price, plus volumetric delivery and regulatory, minus OER, plus HST.
 */
import type { HourRecord } from "../quality/hourly.ts";
import { type ClockArg, deviceToInstant, instantToDeviceText } from "../time.ts";

export type TouCode = "off" | "mid" | "on";
const TOU_OF: Record<number, TouCode> = { 1: "on", 2: "mid", 3: "off" };
export const TOU_CODES: readonly TouCode[] = ["off", "mid", "on"];

export interface MeterHourFull {
  /** UTC instant, ISO 8601. */
  startUtc: string;
  kwh: number;
  /** The utility's energy cost for the hour, CAD. */
  costCad: number | null;
  /** 1 on, 2 mid, 3 off. */
  touCode: number | null;
}

export interface AlignedHour {
  startUtc: string;
  /** Toronto wall time, `YYYY-MM-DD HH:00`. */
  local: string;
  meterKwh: number;
  meterCostCad: number | null;
  tou: TouCode | null;
  /** Coach-house kWh: the clamp's counted value, an estimate, or null. */
  coachKwh: number | null;
  coachEstimated: boolean;
}

/** Join counted clamp hours to the meter's hours (the meter defines the hours). */
export function alignClampToMeter(
  clamp: readonly HourRecord[],
  clock: ClockArg,
  meter: readonly MeterHourFull[],
): AlignedHour[] {
  const byInstant = new Map<number, number>();
  for (const h of clamp) {
    if (h.kwh === null || !h.included) continue;
    byInstant.set(deviceToInstant(h.deviceText, clock).epochMilliseconds, h.kwh);
  }
  return meter.map((m) => {
    const c = byInstant.get(Date.parse(m.startUtc));
    return {
      startUtc: m.startUtc,
      local: instantToDeviceText(m.startUtc, "local_with_dst"),
      meterKwh: m.kwh,
      meterCostCad: m.costCad,
      tou: m.touCode === null ? null : (TOU_OF[m.touCode] ?? null),
      coachKwh: c ?? null,
      coachEstimated: false,
    };
  });
}

export interface MainHouseHour {
  startUtc: string;
  local: string;
  /** meter − coach, clipped at 0; null where the coach house is unknown. */
  kwh: number | null;
  /** meter − coach was negative (clamp error), so it was clipped to 0. */
  negativeResidual: boolean;
  /** The unclipped residual, for the record. */
  residual: number | null;
  coachEstimated: boolean;
}

export function mainHouseSeries(aligned: readonly AlignedHour[]): MainHouseHour[] {
  return aligned.map((a) => {
    if (a.coachKwh === null)
      return {
        startUtc: a.startUtc,
        local: a.local,
        kwh: null,
        negativeResidual: false,
        residual: null,
        coachEstimated: false,
      };
    const residual = round6(a.meterKwh - a.coachKwh);
    return {
      startUtc: a.startUtc,
      local: a.local,
      kwh: Math.max(0, residual),
      negativeResidual: residual < 0,
      residual,
      coachEstimated: a.coachEstimated,
    };
  });
}

export interface OverlapSummary {
  hours: number;
  coachKwh: number;
  meterKwh: number;
  coachEnergyCad: number;
  meterEnergyCad: number;
  kwhShare: number | null;
  energyCostShare: number | null;
}

/** Hours where the clamp measured the coach house (estimates excluded). */
export function overlapSummary(aligned: readonly AlignedHour[]): OverlapSummary {
  let hours = 0;
  let coach = 0;
  let meter = 0;
  let coachCost = 0;
  let meterCost = 0;
  for (const a of aligned) {
    if (a.coachKwh === null || a.coachEstimated) continue;
    hours++;
    coach += a.coachKwh;
    meter += a.meterKwh;
    meterCost += a.meterCostCad ?? 0;
    coachCost += a.coachKwh * priceOf(a);
  }
  return {
    hours,
    coachKwh: coach,
    meterKwh: meter,
    coachEnergyCad: coachCost,
    meterEnergyCad: meterCost,
    kwhShare: meter ? coach / meter : null,
    energyCostShare: meterCost ? coachCost / meterCost : null,
  };
}

/** The utility's own price for the hour, CAD/kWh (0 when it can't be told). */
export const priceOf = (a: Pick<AlignedHour, "meterKwh" | "meterCostCad">) =>
  a.meterCostCad !== null && a.meterKwh > 0 ? a.meterCostCad / a.meterKwh : 0;

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

const monthAdd = (ym: string, k: number) => {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7)) - 1 + k;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  return `${yy}-${String(mm + 1).padStart(2, "0")}`;
};

export interface GapEstimationOptions {
  /** A month needs this share of its meter hours measured by the clamp to stand alone. */
  minCoverage?: number;
  /** How far to look for neighbouring months (± months). */
  maxWindow?: number;
}

/**
 * Fill hours where the clamp is missing but the meter isn't: coach = max(0, meter − the main
 * house's mean for that [month, hour of day]). Months whose clamp coverage is below
 * `minCoverage` borrow hours from neighbouring months (±1, ±2, …) until the pool is big enough.
 */
export function estimateCoachGaps(
  aligned: readonly AlignedHour[],
  o: GapEstimationOptions = {},
): AlignedHour[] {
  const minCoverage = o.minCoverage ?? 0.5;
  const maxWindow = o.maxWindow ?? 6;
  // Main-house samples per month and hour of day, from measured hours.
  const samples = new Map<string, { sum: number[]; n: number[]; total: number; hours: number }>();
  const monthHours = new Map<string, number>();
  for (const a of aligned) {
    const ym = a.local.slice(0, 7);
    monthHours.set(ym, (monthHours.get(ym) ?? 0) + 1);
    if (a.coachKwh === null || a.coachEstimated) continue;
    let s = samples.get(ym);
    if (!s) {
      s = { sum: Array(24).fill(0), n: Array(24).fill(0), total: 0, hours: 0 };
      samples.set(ym, s);
    }
    const h = Number(a.local.slice(11, 13));
    const main = Math.max(0, a.meterKwh - a.coachKwh);
    s.sum[h] = (s.sum[h] ?? 0) + main;
    s.n[h] = (s.n[h] ?? 0) + 1;
    s.total += main;
    s.hours += 1;
  }
  const profiles = new Map<string, number[] | null>();
  const profileFor = (ym: string): number[] | null => {
    const cached = profiles.get(ym);
    if (cached !== undefined) return cached;
    const need = minCoverage * (monthHours.get(ym) ?? 0);
    let result: number[] | null = null;
    for (let k = 0; k <= maxWindow; k++) {
      const pool = {
        sum: Array(24).fill(0) as number[],
        n: Array(24).fill(0) as number[],
        total: 0,
        hours: 0,
      };
      for (let d = -k; d <= k; d++) {
        const s = samples.get(monthAdd(ym, d));
        if (!s) continue;
        for (let h = 0; h < 24; h++) {
          pool.sum[h] = (pool.sum[h] as number) + (s.sum[h] as number);
          pool.n[h] = (pool.n[h] as number) + (s.n[h] as number);
        }
        pool.total += s.total;
        pool.hours += s.hours;
      }
      if (pool.hours > 0 && pool.hours >= need) {
        const mean = pool.total / pool.hours;
        result = pool.sum.map((v, h) =>
          (pool.n[h] as number) > 0 ? v / (pool.n[h] as number) : mean,
        );
        break;
      }
    }
    profiles.set(ym, result);
    return result;
  };
  return aligned.map((a) => {
    if (a.coachKwh !== null) return a;
    const p = profileFor(a.local.slice(0, 7));
    if (!p) return a;
    const est = Math.max(0, a.meterKwh - (p[Number(a.local.slice(11, 13))] as number));
    return { ...a, coachKwh: round6(est), coachEstimated: true };
  });
}

export interface BillForRates {
  days: number;
  kwh: number | null;
  delivery?: number;
  regulatory?: number;
}

export interface DeliveryRates {
  /** Fixed part of delivery, CAD per day. */
  deliveryFixedPerDay: number;
  /** Volumetric part of delivery, ¢/kWh. */
  deliveryCentsPerKwh: number;
  /** Regulatory, ¢/kWh (through the origin). */
  regulatoryCentsPerKwh: number;
  /** Largest |fitted − billed| delivery over the bills, CAD. */
  deliveryMaxErrorCad: number;
  bills: number;
}

/** Least squares on the bills: delivery = a·days + b·kWh (no intercept); regulatory = c·kWh. */
export function deriveDeliveryRates(bills: readonly BillForRates[]): DeliveryRates | null {
  const rows = bills.filter(
    (b): b is Required<BillForRates> & { kwh: number } =>
      b.kwh !== null && b.kwh > 0 && b.delivery !== undefined && b.regulatory !== undefined,
  );
  if (rows.length < 2) return null;
  let sdd = 0;
  let sdk = 0;
  let skk = 0;
  let sdy = 0;
  let sky = 0;
  let skr = 0;
  for (const b of rows) {
    sdd += b.days * b.days;
    sdk += b.days * b.kwh;
    skk += b.kwh * b.kwh;
    sdy += b.days * b.delivery;
    sky += b.kwh * b.delivery;
    skr += b.kwh * b.regulatory;
  }
  const det = sdd * skk - sdk * sdk;
  if (det === 0) return null;
  const a = (sdy * skk - sdk * sky) / det;
  const bk = (sdd * sky - sdk * sdy) / det;
  const maxErr = Math.max(...rows.map((b) => Math.abs(a * b.days + bk * b.kwh - b.delivery)));
  return {
    deliveryFixedPerDay: a,
    deliveryCentsPerKwh: bk * 100,
    regulatoryCentsPerKwh: (skr / skk) * 100,
    deliveryMaxErrorCad: maxErr,
    bills: rows.length,
  };
}

export interface PercentPeriod {
  effectiveFrom: string;
  effectiveTo: string | null;
  percent: number;
}

/** The percentage in effect on a date (0 when none is). */
export function percentOn(rows: readonly PercentPeriod[], date: string): number {
  const r = rows.find(
    (x) => x.effectiveFrom <= date && (x.effectiveTo === null || date <= x.effectiveTo),
  );
  return r ? r.percent / 100 : 0;
}

export const FIXED_CHARGE_MODES = [
  "not_included",
  "kwh_share",
  "half",
  "fixed_percent",
  "none",
] as const;
export type FixedChargeMode = (typeof FIXED_CHARGE_MODES)[number];

export interface StatementOptions {
  deliveryFixedPerDay: number;
  deliveryCentsPerKwh: number;
  regulatoryCentsPerKwh: number;
  oer: readonly PercentPeriod[];
  hst: readonly PercentPeriod[];
  fixedCharge: { mode: FixedChargeMode; percent?: number | null };
  /** Group by calendar month, or by the given bill periods ([start, end) local dates). */
  by: "month" | "bill";
  bills?: readonly { periodStart: string; periodEnd: string }[];
  /** Inclusive local-date range. */
  from?: string;
  to?: string;
  /** Below this clamp coverage a row is marked estimated. */
  coverageThreshold?: number;
}

export interface PeriodPart {
  kwh: number;
  energyCad: number;
  /** Energy + delivery + regulatory − OER + HST for these kWh. */
  allInCad: number;
}

export interface StatementRow {
  key: string;
  label: string;
  from: string;
  to: string;
  days: number;
  meterHours: number;
  measuredHours: number;
  coverage: number;
  estimated: boolean;
  coachKwh: number;
  estimatedKwh: number;
  meterKwh: number;
  /** The meter's kWh in the hours the coach house is known (measured or estimated). */
  knownMeterKwh: number;
  byPeriod: Record<TouCode, PeriodPart>;
  energyCad: number;
  deliveryCad: number;
  regulatoryCad: number;
  subtotalCad: number;
  oerCad: number;
  hstCad: number;
  /** What the coach house's use cost, everything volumetric included. */
  usageAllInCad: number;
  /** The account's fixed delivery charge for the period (before tax), shown separately. */
  fixedChargeAccountCad: number;
  /** The coach house's share of it after tax, or null when not included. */
  fixedChargeCad: number | null;
  totalCad: number;
  /** Coach kWh ÷ the meter's kWh in the same hours (never the hours the clamp missed). */
  kwhShare: number | null;
  /** Coach energy cost ÷ the meter's energy cost in the same hours. */
  energyCostShare: number | null;
}

const emptyParts = (): Record<TouCode, PeriodPart> => ({
  off: { kwh: 0, energyCad: 0, allInCad: 0 },
  mid: { kwh: 0, energyCad: 0, allInCad: 0 },
  on: { kwh: 0, energyCad: 0, allInCad: 0 },
});

const daysBetween = (from: string, to: string) =>
  Temporal.PlainDate.from(from).until(Temporal.PlainDate.from(to), { largestUnit: "days" }).days +
  1;

/** Coach-house statement rows plus a total row (key "total"). */
export function coachStatement(
  aligned: readonly AlignedHour[],
  o: StatementOptions,
): { rows: StatementRow[]; total: StatementRow } {
  const threshold = o.coverageThreshold ?? 0.9;
  const bills = [...(o.bills ?? [])].sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  const groupOf = (date: string): { key: string; from: string; to: string } | null => {
    if (o.by === "month") {
      const ym = date.slice(0, 7);
      const last = Temporal.PlainYearMonth.from(ym)
        .toPlainDate({ day: 1 })
        .add({ months: 1 })
        .subtract({ days: 1 });
      return { key: ym, from: `${ym}-01`, to: last.toString() };
    }
    const b = bills.find((x) => x.periodStart <= date && date < x.periodEnd);
    if (!b) return null;
    const to = Temporal.PlainDate.from(b.periodEnd).subtract({ days: 1 }).toString();
    return { key: b.periodStart, from: b.periodStart, to };
  };

  interface Acc {
    key: string;
    from: string;
    to: string;
    firstDate: string;
    lastDate: string;
    meterHours: number;
    measuredHours: number;
    coachKwh: number;
    estimatedKwh: number;
    meterKwh: number;
    knownMeterKwh: number;
    knownMeterEnergy: number;
    parts: Record<TouCode, PeriodPart>;
    energy: number;
    delivery: number;
    regulatory: number;
    oer: number;
    hst: number;
    taxFactorSum: number;
  }
  const accs = new Map<string, Acc>();
  for (const a of aligned) {
    const date = a.local.slice(0, 10);
    if (o.from && date < o.from) continue;
    if (o.to && date > o.to) continue;
    const g = groupOf(date);
    if (!g) continue;
    let acc = accs.get(g.key);
    if (!acc) {
      acc = {
        ...g,
        firstDate: date,
        lastDate: date,
        meterHours: 0,
        measuredHours: 0,
        coachKwh: 0,
        estimatedKwh: 0,
        meterKwh: 0,
        knownMeterKwh: 0,
        knownMeterEnergy: 0,
        parts: emptyParts(),
        energy: 0,
        delivery: 0,
        regulatory: 0,
        oer: 0,
        hst: 0,
        taxFactorSum: 0,
      };
      accs.set(g.key, acc);
    }
    acc.lastDate = date;
    acc.meterHours++;
    acc.meterKwh += a.meterKwh;
    const oerRate = percentOn(o.oer, date);
    const hstRate = percentOn(o.hst, date);
    acc.taxFactorSum += 1 - oerRate + hstRate;
    if (a.coachKwh === null) continue;
    acc.knownMeterKwh += a.meterKwh;
    acc.knownMeterEnergy += a.meterCostCad ?? 0;
    if (!a.coachEstimated) acc.measuredHours++;
    else acc.estimatedKwh += a.coachKwh;
    const kwh = a.coachKwh;
    const e = kwh * priceOf(a);
    const d = (kwh * o.deliveryCentsPerKwh) / 100;
    const r = (kwh * o.regulatoryCentsPerKwh) / 100;
    const sub = e + d + r;
    acc.coachKwh += kwh;
    acc.energy += e;
    acc.delivery += d;
    acc.regulatory += r;
    acc.oer -= sub * oerRate;
    acc.hst += sub * hstRate;
    if (a.tou) {
      const p = acc.parts[a.tou];
      p.kwh += kwh;
      p.energyCad += e;
      p.allInCad += sub * (1 - oerRate + hstRate);
    }
  }

  const finish = (acc: Acc, label: string): StatementRow => {
    const from = o.from && o.from > acc.from ? o.from : acc.from;
    const to = o.to && o.to < acc.to ? o.to : acc.to;
    const days = daysBetween(from, to);
    const fixedAccount = o.deliveryFixedPerDay * days;
    const taxFactor = acc.meterHours ? acc.taxFactorSum / acc.meterHours : 1;
    const share = acc.knownMeterKwh ? acc.coachKwh / acc.knownMeterKwh : 0;
    const m = o.fixedCharge.mode;
    const fixedShare =
      m === "kwh_share"
        ? share
        : m === "half"
          ? 0.5
          : m === "fixed_percent"
            ? (o.fixedCharge.percent ?? 0) / 100
            : null;
    const fixedChargeCad = fixedShare === null ? null : fixedAccount * fixedShare * taxFactor;
    const subtotal = acc.energy + acc.delivery + acc.regulatory;
    const usage = subtotal + acc.oer + acc.hst;
    const coverage = acc.meterHours ? acc.measuredHours / acc.meterHours : 0;
    return {
      key: acc.key,
      label,
      from,
      to,
      days,
      meterHours: acc.meterHours,
      measuredHours: acc.measuredHours,
      coverage,
      estimated: coverage < threshold,
      coachKwh: acc.coachKwh,
      estimatedKwh: acc.estimatedKwh,
      meterKwh: acc.meterKwh,
      knownMeterKwh: acc.knownMeterKwh,
      byPeriod: acc.parts,
      energyCad: acc.energy,
      deliveryCad: acc.delivery,
      regulatoryCad: acc.regulatory,
      subtotalCad: subtotal,
      oerCad: acc.oer,
      hstCad: acc.hst,
      usageAllInCad: usage,
      fixedChargeAccountCad: m === "none" ? 0 : fixedAccount,
      fixedChargeCad,
      totalCad: usage + (fixedChargeCad ?? 0),
      kwhShare: acc.knownMeterKwh ? share : null,
      energyCostShare: acc.knownMeterEnergy ? acc.energy / acc.knownMeterEnergy : null,
    };
  };

  const list = [...accs.values()].sort((a, b) => a.key.localeCompare(b.key));
  const rows = list.map((acc) => finish(acc, acc.key));
  // The total re-sums the rows (days and the fixed charge follow the rows' own spans).
  const total = finishEmpty();
  total.fixedChargeCad =
    o.fixedCharge.mode === "not_included" || o.fixedCharge.mode === "none" ? null : 0;
  const SUMS = [
    "days",
    "meterHours",
    "measuredHours",
    "coachKwh",
    "estimatedKwh",
    "meterKwh",
    "knownMeterKwh",
    "energyCad",
    "deliveryCad",
    "regulatoryCad",
    "subtotalCad",
    "oerCad",
    "hstCad",
    "usageAllInCad",
    "fixedChargeAccountCad",
    "totalCad",
  ] as const;
  for (const r of rows) {
    if (!total.from || r.from < total.from) total.from = r.from;
    if (r.to > total.to) total.to = r.to;
    for (const k of SUMS) total[k] += r[k];
    for (const k of TOU_CODES) {
      total.byPeriod[k].kwh += r.byPeriod[k].kwh;
      total.byPeriod[k].energyCad += r.byPeriod[k].energyCad;
      total.byPeriod[k].allInCad += r.byPeriod[k].allInCad;
    }
    if (r.fixedChargeCad !== null)
      total.fixedChargeCad = (total.fixedChargeCad ?? 0) + r.fixedChargeCad;
  }
  total.coverage = total.meterHours ? total.measuredHours / total.meterHours : 0;
  total.estimated = total.coverage < threshold;
  total.kwhShare = total.knownMeterKwh ? total.coachKwh / total.knownMeterKwh : null;
  const knownEnergy = list.reduce((s, a) => s + a.knownMeterEnergy, 0);
  total.energyCostShare = knownEnergy ? total.energyCad / knownEnergy : null;
  return { rows, total };
}

function finishEmpty(): StatementRow {
  return {
    key: "total",
    label: "Total",
    from: "",
    to: "",
    days: 0,
    meterHours: 0,
    measuredHours: 0,
    coverage: 0,
    estimated: false,
    coachKwh: 0,
    estimatedKwh: 0,
    meterKwh: 0,
    knownMeterKwh: 0,
    byPeriod: emptyParts(),
    energyCad: 0,
    deliveryCad: 0,
    regulatoryCad: 0,
    subtotalCad: 0,
    oerCad: 0,
    hstCad: 0,
    usageAllInCad: 0,
    fixedChargeAccountCad: 0,
    fixedChargeCad: null,
    totalCad: 0,
    kwhShare: null,
    energyCostShare: null,
  };
}
