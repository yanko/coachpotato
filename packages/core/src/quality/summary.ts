/**
 * Totals and coverage (SPEC §3): raw ⊇ cleaned ⊇ measured.
 * - raw: every row as imported (duplicates included)
 * - cleaned: resolved values of every hour except gaps, dropouts and hard-cap outliers
 *   (suspect edges included)
 * - measured: hours flagged `included` (the default everywhere)
 */
import { daysInMonth } from "../time.ts";
import type { DqResult, HourRecord } from "./hourly.ts";

export const DEFAULT_INCOMPLETE_THRESHOLD = 0.9;

export interface Totals {
  rawKwh: number;
  cleanedKwh: number;
  measuredKwh: number;
  expectedHours: number;
  includedHours: number;
  coverage: number;
}

export interface MonthSummary extends Totals {
  /** YYYY-MM in device time. */
  month: string;
  /** Hours in the whole calendar month (for partial months at the data edges). */
  calendarHours: number;
  incomplete: boolean;
}

export function isCleaned(r: HourRecord): boolean {
  if (r.kwh === null || r.cls === "gap" || r.cls === "dropout") return false;
  if (r.adj === "exclude") return false;
  return !(r.cls === "outlier" && !r.included);
}

function totalsOf(hours: readonly HourRecord[]): Totals {
  let rawKwh = 0;
  let cleanedKwh = 0;
  let measuredKwh = 0;
  let includedHours = 0;
  for (const r of hours) {
    for (const v of r.raw) rawKwh += v;
    if (isCleaned(r)) cleanedKwh += r.kwh as number;
    if (r.included && r.kwh !== null) {
      measuredKwh += r.kwh;
      includedHours++;
    }
  }
  const expectedHours = hours.length;
  return {
    rawKwh,
    cleanedKwh,
    measuredKwh,
    expectedHours,
    includedHours,
    coverage: expectedHours ? includedHours / expectedHours : 0,
  };
}

export interface Summary {
  totals: Totals;
  months: MonthSummary[];
}

export function summarize(
  dq: DqResult,
  incompleteThreshold: number = DEFAULT_INCOMPLETE_THRESHOLD,
): Summary {
  const byMonth = new Map<string, HourRecord[]>();
  for (const r of dq.hours) {
    const m = r.deviceText.slice(0, 7);
    const list = byMonth.get(m);
    if (list) list.push(r);
    else byMonth.set(m, [r]);
  }
  const months: MonthSummary[] = [...byMonth.entries()].map(([month, hs]) => {
    const t = totalsOf(hs);
    return {
      ...t,
      month,
      calendarHours: daysInMonth(month) * 24,
      incomplete: t.coverage < incompleteThreshold,
    };
  });
  return { totals: totalsOf(dq.hours), months };
}
