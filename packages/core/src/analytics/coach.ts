/**
 * Coach house on a shared meter (SPEC §4.5): the utility meter measures main house + coach
 * house, the clamp measures the coach house only. Everything is joined by UTC instant, with
 * Toronto local time for months, hours of day and bill periods.
 *
 * - `alignClampToMeter`: one row per meter hour with the clamp's counted kWh (or null).
 * - `mainHouseSeries`: main = meter − coach, negatives clipped to 0 and flagged.
 * - Gap estimation and the statement: see statement.ts (Efergy-first, SPEC §4.14).
 * - `deriveDeliveryRates`: delivery ≈ $/day + ¢/kWh and regulatory ≈ ¢/kWh from the bills.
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

/** Weighted least squares of y on [days, kWh] (no intercept); null when singular. */
function fit2(rows: readonly { days: number; kwh: number; y: number; w: number }[]) {
  let sdd = 0;
  let sdk = 0;
  let skk = 0;
  let sdy = 0;
  let sky = 0;
  for (const b of rows) {
    sdd += b.w * b.days * b.days;
    sdk += b.w * b.days * b.kwh;
    skk += b.w * b.kwh * b.kwh;
    sdy += b.w * b.days * b.y;
    sky += b.w * b.kwh * b.y;
  }
  const det = sdd * skk - sdk * sdk;
  if (Math.abs(det) < 1e-9 * Math.max(1, sdd * skk)) return null;
  return { a: (sdy * skk - sdk * sky) / det, b: (sdd * sky - sdk * sdy) / det };
}

/**
 * Delivery = a·days + b·kWh (no intercept) and regulatory = c·kWh from the bills (EFC-3).
 * Needs at least 3 bills. Robust: iteratively reweighted least squares with Huber weights
 * (k = 1.345 × MAD-scale of the residuals), so one odd bill (a correction, a meter change)
 * barely moves the rates.
 */
export function deriveDeliveryRates(bills: readonly BillForRates[]): DeliveryRates | null {
  const rows = bills.filter(
    (b): b is Required<BillForRates> & { kwh: number } =>
      b.kwh !== null && b.kwh > 0 && b.delivery !== undefined && b.regulatory !== undefined,
  );
  if (rows.length < MIN_BILLS_FOR_FIT) return null;
  const pts = rows.map((b) => ({ days: b.days, kwh: b.kwh, y: b.delivery, w: 1 }));
  let f = fit2(pts);
  if (!f) return null;
  for (let it = 0; it < 20 && f; it++) {
    const cur: { a: number; b: number } = f;
    const res = pts.map((p) => p.y - cur.a * p.days - cur.b * p.kwh);
    const abs = res.map(Math.abs).sort((x, y) => x - y);
    const mad = (abs[Math.floor(abs.length / 2)] as number) / 0.6745;
    const k = 1.345 * Math.max(mad, 0.01);
    pts.forEach((p, i) => {
      const r = Math.abs(res[i] as number);
      p.w = r <= k ? 1 : k / r;
    });
    const next = fit2(pts);
    if (!next) break;
    const done = Math.abs(next.a - cur.a) < 1e-9 && Math.abs(next.b - cur.b) < 1e-12;
    f = next;
    if (done) break;
  }
  if (!f) return null;
  const { a, b: bk } = f;
  let skk = 0;
  let skr = 0;
  pts.forEach((p, i) => {
    const r = rows[i] as (typeof rows)[number];
    skk += p.w * r.kwh * r.kwh;
    skr += p.w * r.kwh * r.regulatory;
  });
  const maxErr = Math.max(...rows.map((b) => Math.abs(a * b.days + bk * b.kwh - b.delivery)));
  return {
    deliveryFixedPerDay: a,
    deliveryCentsPerKwh: bk * 100,
    regulatoryCentsPerKwh: (skr / skk) * 100,
    deliveryMaxErrorCad: maxErr,
    bills: rows.length,
  };
}

/** Bills needed before the fit replaces the published table (EFC-3). */
export const MIN_BILLS_FOR_FIT = 3;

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
