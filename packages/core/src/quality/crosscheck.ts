/**
 * Cross-checks between the device's own rollups (SPEC §3). The E-Max computes DD and MM from
 * its raw hourly rows, duplicates included (CONTEXT §3), so the checks compare against raw
 * sums, never against cleaned values.
 */
import { daysInMonth } from "../time.ts";
import type { DqResult, RawHourRow } from "./hourly.ts";

export const CROSSCHECK_TOLERANCE_KWH = 0.05;

export interface PeriodValue {
  /** YYYY-MM-DD for daily, YYYY-MM for monthly. */
  period: string;
  kwh: number;
}

export interface CrossCheckMismatch {
  period: string;
  rollupKwh: number;
  hourlyKwh: number;
  diff: number;
}

export interface CrossCheckResult {
  compared: string[];
  /** Periods present in the rollup but not fully covered by hourly data. */
  skipped: string[];
  mismatches: CrossCheckMismatch[];
}

interface Bucket {
  kwh: number;
  hours: Set<string>;
}

function bucketRaw(rows: readonly RawHourRow[], keyLen: number): Map<string, Bucket> {
  const out = new Map<string, Bucket>();
  for (const r of rows) {
    const k = r.deviceText.slice(0, keyLen);
    let b = out.get(k);
    if (!b) {
      b = { kwh: 0, hours: new Set() };
      out.set(k, b);
    }
    b.kwh += r.kwh;
    b.hours.add(r.deviceText);
  }
  return out;
}

function compare(
  rollup: readonly PeriodValue[],
  hourly: Map<string, Bucket>,
  isCovered: (period: string, b: Bucket | undefined) => boolean,
  tolerance: number,
): CrossCheckResult {
  const res: CrossCheckResult = { compared: [], skipped: [], mismatches: [] };
  for (const { period, kwh } of rollup) {
    const b = hourly.get(period);
    if (!isCovered(period, b)) {
      res.skipped.push(period);
      continue;
    }
    res.compared.push(period);
    const hourlyKwh = (b as Bucket).kwh;
    const diff = hourlyKwh - kwh;
    if (Math.abs(diff) > tolerance)
      res.mismatches.push({ period, rollupKwh: kwh, hourlyKwh, diff });
  }
  return res;
}

/** DD vs Σ raw HH per day, for days with all 24 hourly rows present. */
export function crossCheckDaily(
  hh: readonly RawHourRow[],
  dd: readonly PeriodValue[],
  tolerance: number = CROSSCHECK_TOLERANCE_KWH,
): CrossCheckResult {
  return compare(dd, bucketRaw(hh, 10), (_p, b) => (b?.hours.size ?? 0) >= 24, tolerance);
}

/**
 * MM vs Σ raw HH per month, for months that lie entirely inside the HH range (gaps inside the
 * month are fine: the device sums whatever rows it has).
 */
export function crossCheckMonthly(
  hh: readonly RawHourRow[],
  mm: readonly PeriodValue[],
  tolerance: number = CROSSCHECK_TOLERANCE_KWH,
): CrossCheckResult {
  if (hh.length === 0) return { compared: [], skipped: mm.map((m) => m.period), mismatches: [] };
  const times = hh.map((r) => r.deviceText).sort();
  const first = times[0] as string;
  const last = times.at(-1) as string;
  const inside = (month: string) =>
    `${month}-01 00:00` >= first &&
    `${month}-${String(daysInMonth(month)).padStart(2, "0")} 23:00` <= last;
  return compare(mm, bucketRaw(hh, 7), (p, b) => b !== undefined && inside(p), tolerance);
}

/** Months missing between the first and last MM rows. */
export function missingMonths(mm: readonly PeriodValue[]): string[] {
  if (mm.length === 0) return [];
  const have = new Set(mm.map((m) => m.period));
  const sorted = [...have].sort();
  const out: string[] = [];
  let ym = Temporal.PlainYearMonth.from(sorted[0] as string);
  const end = Temporal.PlainYearMonth.from(sorted.at(-1) as string);
  while (Temporal.PlainYearMonth.compare(ym, end) <= 0) {
    const s = ym.toString();
    if (!have.has(s)) out.push(s);
    ym = ym.add({ months: 1 });
  }
  return out;
}

export interface MonthlyTotal {
  month: string;
  kwh: number;
  /** `hh` = rebuilt from hourly (measured); `mm` = device monthly rollup only. */
  source: "hh" | "mm";
  /** Measured hours ÷ hours in the calendar month; `null` for MM-only months. */
  coverage: number | null;
  incomplete: boolean;
  /** The device's MM value, when present. */
  mmKwh: number | null;
}

/**
 * Monthly totals: rebuilt from HH (measured kWh) when HH covers the whole month, otherwise the
 * device's MM value. A month with neither full HH nor MM is rebuilt from partial HH and marked
 * incomplete.
 */
export function rebuildMonthly(
  dq: DqResult,
  mm: readonly PeriodValue[],
  incompleteThreshold = 0.9,
): MonthlyTotal[] {
  const hhMonths = new Map<string, { kwh: number; included: number; expected: number }>();
  for (const r of dq.hours) {
    const m = r.deviceText.slice(0, 7);
    let b = hhMonths.get(m);
    if (!b) {
      b = { kwh: 0, included: 0, expected: 0 };
      hhMonths.set(m, b);
    }
    b.expected++;
    if (r.included && r.kwh !== null) {
      b.kwh += r.kwh;
      b.included++;
    }
  }
  const mmBy = new Map(mm.map((m) => [m.period, m.kwh]));
  const months = [...new Set([...hhMonths.keys(), ...mmBy.keys()])].sort();
  return months.map((month) => {
    const hh = hhMonths.get(month);
    const mmKwh = mmBy.get(month) ?? null;
    const calendarHours = daysInMonth(month) * 24;
    const fullRange = hh !== undefined && hh.expected === calendarHours;
    if (hh && (fullRange || mmKwh === null)) {
      const coverage = hh.included / calendarHours;
      return {
        month,
        kwh: hh.kwh,
        source: "hh",
        coverage,
        incomplete: coverage < incompleteThreshold,
        mmKwh,
      };
    }
    return { month, kwh: mmKwh as number, source: "mm", coverage: null, incomplete: false, mmKwh };
  });
}
