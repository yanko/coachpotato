/**
 * Clock-offset detection: which device clock makes the clamp line up best with the utility
 * meter? For each candidate clock the clamp's device hours are mapped to UTC instants and
 * joined with the meter's hours; the Pearson correlation of the joined kWh ranks the
 * candidates. The meter can measure more than the clamp (a sub-meter on a shared meter): only
 * the timing has to agree, not the amounts.
 */
import type { HourRecord } from "../quality/hourly.ts";
import { type Clock, clockLabel, deviceToInstant } from "../time.ts";

export interface MeterHour {
  /** UTC instant, ISO 8601. */
  startUtc: string;
  kwh: number;
}

export interface OffsetCandidate {
  clock: Clock;
  label: string;
  /** Pearson r of clamp vs meter kWh over the joined hours; null with < 3 pairs or no variance. */
  r: number | null;
  /** Joined hours. */
  n: number;
}

export interface OffsetDetection {
  candidates: OffsetCandidate[];
  /** Best candidate, or null when no candidate has enough joined hours to judge. */
  best: OffsetCandidate | null;
  /** Joined hours a candidate needs before it can be called best. */
  minHours: number;
}

/** A week of overlapping hours before a clock is suggested. */
export const OFFSET_MIN_HOURS = 168;

/** Same real-time mapping (standard time = UTC-05:00 fixed). */
export const sameClock = (a: Clock, b: Clock) => clockLabel(a) === clockLabel(b);

/** Toronto local time plus fixed UTC−07:00 … UTC−02:00 (±2 h around EST/EDT). */
export const OFFSET_CANDIDATES: readonly Clock[] = [
  { mode: "local_with_dst" },
  ...[-420, -360, -300, -240, -180, -120].map(
    (m): Clock => ({ mode: "fixed_offset", offsetMinutes: m }),
  ),
];

export function pearson(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i] as number;
    sy += ys[i] as number;
  }
  const mx = sx / n;
  const my = sy / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = (xs[i] as number) - mx;
    const dy = (ys[i] as number) - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

/**
 * @param clamp counted clamp hours (excluded hours and gaps are skipped)
 * @param meter meter hours keyed by UTC instant
 */
export function offsetDetection(
  clamp: readonly HourRecord[],
  meter: readonly MeterHour[],
  candidates: readonly Clock[] = OFFSET_CANDIDATES,
  minHours = OFFSET_MIN_HOURS,
): OffsetDetection {
  const byInstant = new Map<number, number>();
  for (const m of meter) byInstant.set(Date.parse(m.startUtc), m.kwh);
  const counted = clamp.filter((h) => h.kwh !== null && h.included);
  const out: OffsetCandidate[] = candidates.map((clock) => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const h of counted) {
      const t = deviceToInstant(h.deviceText, clock).epochMilliseconds;
      const m = byInstant.get(t);
      if (m === undefined) continue;
      xs.push(h.kwh as number);
      ys.push(m);
    }
    const r = pearson(xs, ys);
    return {
      clock,
      label: clockLabel(clock),
      r: r === null ? null : Math.round(r * 1e4) / 1e4,
      n: xs.length,
    };
  });
  const ranked = [...out].sort((a, b) => (b.r ?? -2) - (a.r ?? -2));
  const top = ranked[0];
  const best = top && top.r !== null && top.n >= minHours ? top : null;
  return { candidates: ranked, best, minHours };
}
