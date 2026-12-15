/**
 * Chart- and page-ready aggregates (SPEC §4.4). The web app only renders what these return:
 * no aggregation happens in React. Missing data is `null`, never 0.
 */
import { type HourRecord, percentile, type QualityClass } from "../quality/hourly.ts";
import { isCleaned, summarize } from "../quality/summary.ts";
import { addDeviceHours, deviceHoursBetween } from "../time.ts";

/** A stored hourly reading (one row of `readings` with its derived quality). */
export interface StoredHour {
  deviceText: string;
  kwh: number;
  cls: QualityClass;
  included: boolean;
  note?: string | null;
}

/** Expand stored readings into a continuous hourly series; missing hours become `gap`. */
export function fillHours(rows: readonly StoredHour[]): HourRecord[] {
  if (rows.length === 0) return [];
  const sorted = [...rows].sort((a, b) => a.deviceText.localeCompare(b.deviceText));
  const first = sorted[0] as StoredHour;
  const last = sorted.at(-1) as StoredHour;
  const byText = new Map(sorted.map((r) => [r.deviceText, r]));
  const n = deviceHoursBetween(first.deviceText, last.deviceText) + 1;
  const out: HourRecord[] = [];
  let t = first.deviceText;
  for (let i = 0; i < n; i++) {
    const r = byText.get(t);
    out.push(
      r
        ? {
            deviceText: t,
            kwh: r.kwh,
            raw: [r.kwh],
            cls: r.cls,
            included: r.included,
            duplicate: false,
            ...(r.note ? { note: r.note } : {}),
          }
        : { deviceText: t, kwh: null, raw: [], cls: "gap", included: false, duplicate: false },
    );
    t = addDeviceHours(t, 1);
  }
  return out;
}

export type BandKind = "gap" | "dropout" | "excluded";

export interface Band {
  kind: BandKind;
  /** First and last device hour of the run (inclusive). */
  start: string;
  end: string;
  hours: number;
}

export interface HourlyPoint {
  t: string;
  /** Resolved kWh when the hour has a usable value (`isCleaned`); null for gaps and dropouts. */
  kwh: number | null;
  cls: QualityClass;
  included: boolean;
  /** The reading override that changed this hour (adjusted/calibrated layers). */
  adj?: HourRecord["adj"];
}

function bandKind(r: HourRecord): BandKind | null {
  if (r.cls === "gap") return "gap";
  if (r.cls === "dropout") return "dropout";
  if (!r.included) return "excluded";
  return null;
}

/** Runs of gap / dropout / excluded hours, for chart shading. */
export function bandsOf(hours: readonly HourRecord[]): Band[] {
  const out: Band[] = [];
  let cur: Band | null = null;
  for (const r of hours) {
    const k = bandKind(r);
    if (cur && k === cur.kind) {
      cur.end = r.deviceText;
      cur.hours++;
      continue;
    }
    if (cur) out.push(cur);
    cur = k ? { kind: k, start: r.deviceText, end: r.deviceText, hours: 1 } : null;
  }
  if (cur) out.push(cur);
  return out;
}

const inRange = (t: string, from?: string, to?: string) => (!from || t >= from) && (!to || t <= to);

export function hourlySeries(
  hours: readonly HourRecord[],
  range: { from?: string; to?: string } = {},
): { points: HourlyPoint[]; bands: Band[] } {
  const sel = hours.filter((r) => inRange(r.deviceText, range.from, range.to));
  return {
    points: sel.map((r) => ({
      t: r.deviceText,
      kwh: isCleaned(r) ? r.kwh : null,
      cls: r.cls,
      included: r.included,
      ...(r.adj ? { adj: r.adj } : {}),
    })),
    bands: bandsOf(sel),
  };
}

export interface DayPoint {
  /** YYYY-MM-DD (device date). */
  date: string;
  /** Measured kWh (included hours); null when the day has none. */
  kwh: number | null;
  includedHours: number;
  /** Hours of this day inside the series (24 except at the data edges). */
  expectedHours: number;
  /** includedHours ÷ 24. */
  coverage: number;
  gapHours: number;
  dropoutHours: number;
  excludedHours: number;
  /** 7-day trailing mean of `kwh` over days that have data; null until there are any. */
  avg7: number | null;
}

export function dailySeries(hours: readonly HourRecord[]): DayPoint[] {
  const days = new Map<string, DayPoint>();
  for (const r of hours) {
    const date = r.deviceText.slice(0, 10);
    let d = days.get(date);
    if (!d) {
      d = {
        date,
        kwh: null,
        includedHours: 0,
        expectedHours: 0,
        coverage: 0,
        gapHours: 0,
        dropoutHours: 0,
        excludedHours: 0,
        avg7: null,
      };
      days.set(date, d);
    }
    d.expectedHours++;
    if (r.cls === "gap") d.gapHours++;
    else if (r.cls === "dropout") d.dropoutHours++;
    else if (!r.included) d.excludedHours++;
    if (r.included && r.kwh !== null) {
      d.kwh = (d.kwh ?? 0) + r.kwh;
      d.includedHours++;
    }
  }
  const out = [...days.values()];
  for (let i = 0; i < out.length; i++) {
    const d = out[i] as DayPoint;
    d.coverage = d.includedHours / 24;
    const win = out.slice(Math.max(0, i - 6), i + 1).filter((x) => x.kwh !== null);
    d.avg7 = win.length ? win.reduce((s, x) => s + (x.kwh as number), 0) / win.length : null;
  }
  return out;
}

/** Load shape: one cell per (date, device hour). `kwh` null when the hour has no usable value. */
export function hourDayMatrix(hours: readonly HourRecord[]): {
  dates: string[];
  cells: [dateIndex: number, hour: number, kwh: number | null][];
} {
  const dates: string[] = [];
  const index = new Map<string, number>();
  const cells: [number, number, number | null][] = [];
  for (const r of hours) {
    const date = r.deviceText.slice(0, 10);
    let i = index.get(date);
    if (i === undefined) {
      i = dates.length;
      dates.push(date);
      index.set(date, i);
    }
    cells.push([i, Number(r.deviceText.slice(11, 13)), r.included ? r.kwh : null]);
  }
  return { dates, cells };
}

export interface IssueLike {
  kind: string;
  hours: number;
  kwhAffected: number;
  excluded: boolean;
}

export interface IssueGroup {
  kind: string;
  class: GroupClass;
  count: number;
  hours: number;
  kwhAffected: number;
  excludedCount: number;
}

/**
 * SPEC §4.2: an *issue* is data that is missing or ambiguous (gap, dropout, duplicate); a
 * *flag* is data that is present but suspicious (outlier, flat-line, suspect edge, DST
 * anomaly) and is listed for review.
 */
export const PROBLEM_KINDS = ["gap", "dropout", "duplicate"] as const;
export type GroupClass = "issue" | "flag";
export const groupClass = (kind: string): GroupClass =>
  (PROBLEM_KINDS as readonly string[]).includes(kind) ? "issue" : "flag";

export function issueGroups(issues: readonly IssueLike[]): IssueGroup[] {
  const g = new Map<string, IssueGroup>();
  for (const i of issues) {
    const x = g.get(i.kind) ?? {
      kind: i.kind,
      class: groupClass(i.kind),
      count: 0,
      hours: 0,
      kwhAffected: 0,
      excludedCount: 0,
    };
    x.count++;
    x.hours += i.hours;
    x.kwhAffected += i.kwhAffected;
    if (i.excluded) x.excludedCount++;
    g.set(i.kind, x);
  }
  return [...g.values()].sort((a, b) => a.kind.localeCompare(b.kind));
}

export interface Overview {
  range: { first: string; last: string } | null;
  totals: ReturnType<typeof summarize>["totals"] | null;
  months: ReturnType<typeof summarize>["months"];
  /** Last 12 months of the data (365 days ending at the last reading). */
  last12: {
    from: string;
    to: string;
    measuredKwh: number;
    includedHours: number;
    expectedHours: number;
    coverage: number;
    avgDailyKwh: number | null;
  } | null;
  /** p05 of included 00:00–05:00 hours in the last 30 days, in watts. */
  baseloadW: number | null;
  /** The 30-day window the always-on load is taken from. */
  baseloadWindow: { from: string; to: string } | null;
  /** Highest included hour in the last 12 months. */
  peakHour: { t: string; kwh: number } | null;
  health: {
    /** Coverage of the last 12 months, 0–100, one decimal. */
    score: number;
    grade: "good" | "fair" | "poor";
    /** Distinct problem groups present (gap, dropout, duplicate). */
    problemGroups: string[];
  } | null;
}

export function overview(hours: readonly HourRecord[], issues: readonly IssueLike[]): Overview {
  if (hours.length === 0) {
    return {
      range: null,
      totals: null,
      months: [],
      last12: null,
      baseloadW: null,
      baseloadWindow: null,
      peakHour: null,
      health: null,
    };
  }
  const first = (hours[0] as HourRecord).deviceText;
  const last = (hours.at(-1) as HourRecord).deviceText;
  const sum = summarize({ hours: [...hours], issues: [], settings: {} as never });

  const from12 = addDeviceHours(last, -(365 * 24 - 1));
  const win = hours.filter((r) => r.deviceText >= from12);
  let measured = 0;
  let included = 0;
  for (const r of win) {
    if (r.included && r.kwh !== null) {
      measured += r.kwh;
      included++;
    }
  }
  // Hours before the first reading count as missing: "last 12 months" is a fixed window.
  const expected = 365 * 24;
  const coverage = included / expected;

  const from30 = addDeviceHours(last, -(30 * 24 - 1));
  const night = hours
    .filter(
      (r) =>
        r.deviceText >= from30 &&
        r.included &&
        r.kwh !== null &&
        Number(r.deviceText.slice(11, 13)) < 5,
    )
    .map((r) => r.kwh as number)
    .sort((a, b) => a - b);

  let peak: { t: string; kwh: number } | null = null;
  for (const r of win) {
    if (r.included && r.kwh !== null && (!peak || r.kwh > peak.kwh))
      peak = { t: r.deviceText, kwh: r.kwh };
  }

  const score = Math.round(coverage * 1000) / 10;
  const present = new Set(issues.map((i) => i.kind));
  return {
    range: { first, last },
    totals: sum.totals,
    months: sum.months,
    last12: {
      from: win[0]?.deviceText ?? first,
      to: last,
      measuredKwh: measured,
      includedHours: included,
      expectedHours: expected,
      coverage,
      avgDailyKwh: included ? (measured / included) * 24 : null,
    },
    baseloadW: night.length ? percentile(night, 0.05) * 1000 : null,
    // Device-time strings sort chronologically; the window can't start before the data.
    baseloadWindow: { from: [from30, first].sort().at(-1) as string, to: last },
    peakHour: peak,
    health: {
      score,
      grade: score >= 95 ? "good" : score >= 80 ? "fair" : "poor",
      problemGroups: PROBLEM_KINDS.filter((k) => present.has(k)),
    },
  };
}
