/**
 * Recent change for the dashboard's KPI deltas. Pure and import-free so the browser can load it
 * on its own (`@coachpotato/core/compare`), without the parsers or the workbook writer.
 */

/** The fields of a day this needs (a structural subset of `DayPoint`). */
export interface DayKwh {
  /** YYYY-MM-DD (device date). */
  date: string;
  /** Measured kWh; null when the day has no measured hours. */
  kwh: number | null;
  includedHours: number;
}

export interface WindowAverage {
  /** First and last date of the window (inclusive). */
  from: string;
  to: string;
  /** Measured kWh ÷ measured hours × 24; null when under `minCoverage` of the hours were measured. */
  avgDailyKwh: number | null;
  /** Measured hours ÷ (days × 24). */
  coverage: number;
}

export interface RecentChange {
  days: number;
  current: WindowAverage;
  previous: WindowAverage;
  /** (current − previous) ÷ previous; null when either side is null or previous is 0. */
  change: number | null;
}

function windowAverage(days: DayKwh[], minCoverage: number): WindowAverage {
  let kwh = 0;
  let hours = 0;
  for (const d of days) {
    if (d.kwh === null || d.includedHours <= 0) continue;
    kwh += d.kwh;
    hours += d.includedHours;
  }
  const coverage = hours / (days.length * 24);
  return {
    from: days[0]?.date ?? "",
    to: days.at(-1)?.date ?? "",
    avgDailyKwh: coverage >= minCoverage ? (kwh / hours) * 24 : null,
    coverage,
  };
}

/**
 * Average per measured day over the last `window` days of the series against the `window` days
 * before them (consecutive entries of a day-per-row series, sorted by date). Null when the
 * series is shorter than two windows. A side measured on fewer than `minCoverage` of its hours
 * has no average, so a mostly-missing month never shows as a big drop.
 */
export function recentChange(
  series: DayKwh[],
  window = 30,
  minCoverage = 0.5,
): RecentChange | null {
  if (window < 1 || series.length < window * 2) return null;
  const current = windowAverage(series.slice(-window), minCoverage);
  const previous = windowAverage(series.slice(-window * 2, -window), minCoverage);
  const change =
    current.avgDailyKwh === null || previous.avgDailyKwh === null || previous.avgDailyKwh === 0
      ? null
      : (current.avgDailyKwh - previous.avgDailyKwh) / previous.avgDailyKwh;
  return { days: window, current, previous, change };
}
