/**
 * Hourly data-quality engine (SPEC §3). Works in device-hour space: the expected series is the
 * naive, DST-free sequence of hours between the first and last reading.
 */
import {
  addDeviceHours,
  type ClockMode,
  deviceHoursBetween,
  dstStatus,
  dstTransitions,
  parseDeviceHour,
} from "../time.ts";

export const QUALITY_CLASSES = [
  "ok",
  "gap",
  "dropout",
  "suspect_edge",
  "outlier",
  "flatline",
  "dst_ambiguous",
  "estimated",
] as const;
export type QualityClass = (typeof QUALITY_CLASSES)[number];

export interface RawHourRow {
  deviceText: string;
  kwh: number;
}

export interface HourRecord {
  deviceText: string;
  /** Resolved value; `null` for a gap. */
  kwh: number | null;
  /** Every raw value for this timestamp, in file order. */
  raw: number[];
  cls: QualityClass;
  /** Counts toward measured totals. */
  included: boolean;
  /** More than one raw row had this timestamp. */
  duplicate: boolean;
  note?: string;
  /** Set by a reading override in the adjusted layer (analytics/layers.ts). */
  adj?: "set" | "scale" | "exclude" | "real_zero" | "known_total";
  /** The quality class before a layer changed it (raw layer, overrides). */
  orig?: QualityClass;
}

export type IssueKind =
  "gap" | "dropout" | "duplicate" | "suspect_edge" | "outlier" | "flatline" | "dst_anomaly";

export interface QualityIssue {
  kind: IssueKind;
  start: string;
  end: string;
  hours: number;
  /** kWh in the affected hours (raw for dropouts/duplicates, resolved otherwise). */
  kwhAffected: number;
  /** Whether the affected hours are excluded from measured totals. */
  excluded: boolean;
  detail?: string;
}

export interface DqSettings {
  clockMode: ClockMode;
  /** Minimum run of 0.00 hours that counts as a transmitter dropout. */
  dropoutMinHours: number;
  /** Edge cutoff = edgeFactor × the month's p05 of ok hours. */
  edgeFactor: number;
  /** Cutoff used when the month has fewer than `edgeMinOkHours` ok hours. */
  edgeFallbackKwh: number;
  edgeMinOkHours: number;
  /** Duplicate disagreement ratio (both values > 0) that excludes an edge hour. */
  edgeDupRatio: number;
  serviceAmps: number;
  serviceVolts: number;
  /** Robust z-score threshold vs the same hour-of-week (±`outlierWindowWeeks`). */
  outlierK: number;
  /**
   * MAD floor = max(MAD, rel × median, kWh). Hourly load is on/off-heavy, so a raw MAD is
   * often tiny and flags ordinary appliance hours.
   */
  outlierMadFloorRel: number;
  outlierMadFloorKwh: number;
  outlierWindowWeeks: number;
  /** Minimum comparison samples for the robust z-score. */
  outlierMinSamples: number;
  flatlineHours: number;
}

export const DEFAULT_DQ_SETTINGS: DqSettings = {
  clockMode: "device_standard_time",
  dropoutMinHours: 3,
  edgeFactor: 0.5,
  edgeFallbackKwh: 0.3,
  edgeMinOkHours: 168,
  edgeDupRatio: 2,
  serviceAmps: 200,
  serviceVolts: 240,
  outlierK: 6,
  outlierMadFloorRel: 1,
  outlierMadFloorKwh: 0.2,
  outlierWindowWeeks: 4,
  outlierMinSamples: 6,
  flatlineHours: 6,
};

export interface DqResult {
  hours: HourRecord[];
  issues: QualityIssue[];
  settings: DqSettings;
}

/** Hard cap in kWh per hour: service amps × volts / 1000. */
export function hardCapKwh(s: Pick<DqSettings, "serviceAmps" | "serviceVolts">): number {
  return (s.serviceAmps * s.serviceVolts) / 1000;
}

/**
 * Resolve duplicate rows for one timestamp: keep the later row, unless it is 0 and an earlier
 * row is non-zero (a device reset writes 0.00 next to the real value).
 */
export function resolveDuplicate(values: readonly number[]): number {
  const last = values.at(-1);
  if (last === undefined) throw new RangeError("No values to resolve");
  if (last !== 0) return last;
  for (let i = values.length - 2; i >= 0; i--) {
    const v = values[i] as number;
    if (v > 0) return v;
  }
  return last;
}

/** Lower nearest-rank percentile on (n − 1): sorted[floor(p × (n − 1))]. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) throw new RangeError("percentile of empty list");
  return sorted[Math.floor(p * (sorted.length - 1))] as number;
}

export function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

const sum = (xs: Iterable<number>) => {
  let t = 0;
  for (const x of xs) t += x;
  return t;
};

/** Contiguous runs of indexes where `pred` holds. */
function runs(n: number, pred: (i: number) => boolean): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const on = i < n && pred(i);
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      out.push([start, i - 1]);
      start = -1;
    }
  }
  return out;
}

export function analyzeHourly(
  rows: readonly RawHourRow[],
  overrides: Partial<DqSettings> = {},
): DqResult {
  const s: DqSettings = { ...DEFAULT_DQ_SETTINGS, ...overrides };
  if (rows.length === 0) return { hours: [], issues: [], settings: s };

  const byTime = new Map<string, number[]>();
  for (const r of rows) {
    parseDeviceHour(r.deviceText); // validates
    const list = byTime.get(r.deviceText);
    if (list) list.push(r.kwh);
    else byTime.set(r.deviceText, [r.kwh]);
  }
  const times = [...byTime.keys()].sort();
  const first = times[0] as string;
  const last = times.at(-1) as string;
  const n = deviceHoursBetween(first, last) + 1;

  const hours: HourRecord[] = [];
  for (let i = 0; i < n; i++) {
    const t = addDeviceHours(first, i);
    const raw = byTime.get(t);
    hours.push(
      raw
        ? {
            deviceText: t,
            kwh: resolveDuplicate(raw),
            raw,
            cls: "ok",
            included: true,
            duplicate: raw.length > 1,
          }
        : { deviceText: t, kwh: null, raw: [], cls: "gap", included: false, duplicate: false },
    );
  }
  const h = (i: number) => hours[i] as HourRecord;
  const issues: QualityIssue[] = [];

  // Gaps
  for (const [a, b] of runs(n, (i) => h(i).cls === "gap")) {
    issues.push({
      kind: "gap",
      start: h(a).deviceText,
      end: h(b).deviceText,
      hours: b - a + 1,
      kwhAffected: 0,
      excluded: true,
    });
  }

  // Dropouts: runs of resolved 0.00 of at least N hours
  for (const [a, b] of runs(n, (i) => h(i).kwh === 0)) {
    if (b - a + 1 < s.dropoutMinHours) continue;
    for (let i = a; i <= b; i++) Object.assign(h(i), { cls: "dropout", included: false });
    issues.push({
      kind: "dropout",
      start: h(a).deviceText,
      end: h(b).deviceText,
      hours: b - a + 1,
      kwhAffected: 0,
      excluded: true,
    });
  }

  // Duplicates (reported; resolution already applied)
  for (const r of hours) {
    if (!r.duplicate) continue;
    issues.push({
      kind: "duplicate",
      start: r.deviceText,
      end: r.deviceText,
      hours: 1,
      kwhAffected: sum(r.raw) - (r.kwh ?? 0),
      excluded: false,
      detail: `raw ${r.raw.join(" / ")} → kept ${r.kwh}`,
    });
  }

  // Suspect edges: ok hours next to a gap or dropout
  const isHole = (i: number) => i >= 0 && i < n && (h(i).cls === "gap" || h(i).cls === "dropout");
  const edgeIdx: number[] = [];
  for (let i = 0; i < n; i++) {
    if (h(i).cls === "ok" && (isHole(i - 1) || isHole(i + 1))) {
      h(i).cls = "suspect_edge";
      edgeIdx.push(i);
    }
  }
  const okByMonth = new Map<string, number[]>();
  for (const r of hours) {
    if (r.cls !== "ok" || r.kwh === null) continue;
    const m = r.deviceText.slice(0, 7);
    const list = okByMonth.get(m);
    if (list) list.push(r.kwh);
    else okByMonth.set(m, [r.kwh]);
  }
  const cutoffByMonth = new Map<string, { cutoff: number; p05: number | null }>();
  for (const i of edgeIdx) {
    const r = h(i);
    const kwh = r.kwh as number;
    const month = r.deviceText.slice(0, 7);
    let c = cutoffByMonth.get(month);
    if (!c) {
      const ok = (okByMonth.get(month) ?? []).sort((a, b) => a - b);
      const p05 = ok.length >= s.edgeMinOkHours ? percentile(ok, 0.05) : null;
      c = { p05, cutoff: p05 === null ? s.edgeFallbackKwh : s.edgeFactor * p05 };
      cutoffByMonth.set(month, c);
    }
    const positive = r.raw.filter((v) => v > 0);
    const dupDisagree =
      r.duplicate &&
      positive.length === r.raw.length &&
      Math.max(...positive) / Math.min(...positive) > s.edgeDupRatio;
    const low = kwh < c.cutoff;
    r.included = !(low || dupDisagree);
    r.note = low
      ? `below cutoff ${c.cutoff.toFixed(3)} kWh (${c.p05 === null ? "fallback" : `${s.edgeFactor} × p05 ${c.p05}`})`
      : dupDisagree
        ? `duplicate values disagree > ${s.edgeDupRatio}× (${r.raw.join(" / ")})`
        : "adjacent to a gap or dropout; kept";
    issues.push({
      kind: "suspect_edge",
      start: r.deviceText,
      end: r.deviceText,
      hours: 1,
      kwhAffected: kwh,
      excluded: !r.included,
      detail: r.note,
    });
  }

  // Outliers: hard cap (excluded) or robust z-score vs same hour-of-week ±W weeks (flagged)
  const cap = hardCapKwh(s);
  const week = 168;
  for (let i = 0; i < n; i++) {
    const r = h(i);
    if (r.cls !== "ok" || r.kwh === null) continue;
    if (r.kwh > cap) {
      Object.assign(r, { cls: "outlier", included: false, note: `above hard cap ${cap} kWh/h` });
      issues.push({
        kind: "outlier",
        start: r.deviceText,
        end: r.deviceText,
        hours: 1,
        kwhAffected: r.kwh,
        excluded: true,
        detail: r.note,
      });
      continue;
    }
    const peers: number[] = [];
    for (let k = -s.outlierWindowWeeks; k <= s.outlierWindowWeeks; k++) {
      const j = i + k * week;
      if (k === 0 || j < 0 || j >= n) continue;
      const p = h(j);
      if (p.kwh !== null && (p.cls === "ok" || p.cls === "outlier" || p.cls === "flatline"))
        peers.push(p.kwh);
    }
    if (peers.length < s.outlierMinSamples) continue;
    const med = median(peers);
    const mad = Math.max(
      median(peers.map((v) => Math.abs(v - med))),
      s.outlierMadFloorRel * med,
      s.outlierMadFloorKwh,
    );
    const z = (0.6745 * (r.kwh - med)) / mad;
    if (z > s.outlierK) {
      Object.assign(r, {
        cls: "outlier",
        note: `robust z ${z.toFixed(1)} vs same hour-of-week (median ${med})`,
      });
      issues.push({
        kind: "outlier",
        start: r.deviceText,
        end: r.deviceText,
        hours: 1,
        kwhAffected: r.kwh,
        excluded: false,
        detail: r.note,
      });
    }
  }

  // Flat-lines: identical non-zero value for ≥ N hours
  for (const [a, b] of runs(n, (i) => h(i).kwh !== null && (h(i).kwh as number) > 0)) {
    let start = a;
    for (let i = a + 1; i <= b + 1; i++) {
      if (i <= b && h(i).kwh === h(start).kwh) continue;
      if (i - start >= s.flatlineHours) {
        for (let j = start; j < i; j++) if (h(j).cls === "ok") h(j).cls = "flatline";
        issues.push({
          kind: "flatline",
          start: h(start).deviceText,
          end: h(i - 1).deviceText,
          hours: i - start,
          kwhAffected: (h(start).kwh as number) * (i - start),
          excluded: false,
          detail: `${h(start).kwh} kWh repeated ${i - start} h (stuck sensor?)`,
        });
      }
      start = i;
    }
  }

  // DST anomalies vs clock mode
  for (const tr of dstTransitions(first.slice(0, 10), last.slice(0, 10))) {
    const hh = String(tr.hour).padStart(2, "0");
    const t = `${tr.date} ${hh}:00`;
    const rec = byTime.get(t);
    if (tr.kind === "spring_forward") {
      if (!rec && s.clockMode !== "local_with_dst") {
        issues.push({
          kind: "dst_anomaly",
          start: t,
          end: t,
          hours: 1,
          kwhAffected: 0,
          excluded: false,
          detail:
            "No row for the skipped 02:00 hour: the device clock may follow DST (consider clock_mode local_with_dst)",
        });
      }
      if (rec && s.clockMode === "local_with_dst") {
        const idx = deviceHoursBetween(first, t);
        const r = h(idx);
        if (r.cls === "ok" && dstStatus(parseDeviceHour(t)) === "nonexistent") {
          r.cls = "dst_ambiguous";
          r.note = "nonexistent local hour under local_with_dst";
        }
        issues.push({
          kind: "dst_anomaly",
          start: t,
          end: t,
          hours: 1,
          kwhAffected: r.kwh ?? 0,
          excluded: false,
          detail:
            "Row for a nonexistent local hour: the device clock likely ignores DST (consider device_standard_time)",
        });
      }
    } else {
      const count = rec?.length ?? 0;
      if (count >= 2 && s.clockMode !== "local_with_dst") {
        issues.push({
          kind: "dst_anomaly",
          start: t,
          end: t,
          hours: 1,
          kwhAffected: 0,
          excluded: false,
          detail:
            "Repeated 01:00 on the fall-back date: the device clock may follow DST (consider clock_mode local_with_dst)",
        });
      }
      if (count === 1 && s.clockMode === "local_with_dst") {
        issues.push({
          kind: "dst_anomaly",
          start: t,
          end: t,
          hours: 1,
          kwhAffected: 0,
          excluded: false,
          detail:
            "Only one 01:00 row on the fall-back date: one local hour is missing (the device clock likely ignores DST)",
        });
      }
    }
  }

  issues.sort((a, b) =>
    a.start < b.start ? -1 : a.start > b.start ? 1 : a.kind.localeCompare(b.kind),
  );
  return { hours, issues, settings: s };
}
