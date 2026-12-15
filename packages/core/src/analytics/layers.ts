/**
 * Data layers (SPEC §4.9): raw → cleaned → adjusted → calibrated. The stored readings are the
 * cleaned layer; the others are derived on read, so overrides never touch `readings` and a
 * rebuild can't lose them.
 *
 * - raw: every imported value as-is (dropout zeros count as 0.00); gaps stay missing.
 * - cleaned: the quality rules (gaps, dropouts and implausible hours are missing/excluded).
 * - adjusted: cleaned + reading overrides, applied in creation order.
 * - calibrated: adjusted × the sensor's calibration factor.
 */
import type { HourRecord } from "../quality/hourly.ts";
import { isCleaned } from "../quality/summary.ts";

export const LAYERS = ["raw", "cleaned", "adjusted", "calibrated"] as const;
export type Layer = (typeof LAYERS)[number];
export const DEFAULT_LAYER: Layer = "calibrated";

export const OVERRIDE_OPS = ["set", "scale", "exclude", "real_zero", "known_total"] as const;
export type OverrideOp = (typeof OVERRIDE_OPS)[number];

/**
 * One active reading override over an inclusive device-hour range.
 * - set: every hour in the range becomes `value` kWh (gaps and dropouts included).
 * - scale: hours with a usable value are multiplied by `value` percent (110 = ×1.10).
 * - exclude: hours in the range drop out of every total.
 * - real_zero: gap and dropout hours become a real 0.00 (the power really was off).
 * - known_total: `value` is the true total for the range (a bill or meter read); the missing
 *   (gap/dropout) hours get the difference to the measured hours, spread evenly.
 */
export interface Override {
  id: number;
  from: string;
  to: string;
  op: OverrideOp;
  value: number | null;
}

export interface OverrideEffect {
  id: number;
  /** Hours whose value or counting changed. */
  hours: number;
  /** Counted kWh in the range before and after this override. */
  kwhBefore: number;
  kwhAfter: number;
  /** Why the override changed nothing, when it didn't. */
  warning: string | null;
}

const inRange = (t: string, o: Pick<Override, "from" | "to">) => t >= o.from && t <= o.to;
const counted = (r: HourRecord) => r.included && r.kwh !== null;
const missing = (r: HourRecord) => r.cls === "gap" || r.cls === "dropout";
const sumCounted = (hs: readonly HourRecord[]) =>
  hs.reduce((s, r) => s + (counted(r) ? (r.kwh as number) : 0), 0);

/** Validation shared by the API and the web form; null when valid. */
export function overrideProblem(o: Omit<Override, "id">): string | null {
  if (o.from > o.to) return "The range ends before it starts.";
  const needsValue = o.op === "set" || o.op === "scale" || o.op === "known_total";
  if (needsValue && (o.value === null || !Number.isFinite(o.value) || o.value < 0))
    return "This change needs a value of 0 or more.";
  if (!needsValue && o.value !== null) return "This change takes no value.";
  if (o.op === "scale" && o.value === 0) return "Use “exclude” instead of scaling to 0 %.";
  return null;
}

function applyOne(hours: HourRecord[], o: Override): OverrideEffect {
  const idx: number[] = [];
  hours.forEach((r, i) => {
    if (inRange(r.deviceText, o)) idx.push(i);
  });
  const sel = idx.map((i) => hours[i] as HourRecord);
  const kwhBefore = sumCounted(sel);
  let changed = 0;
  let warning: string | null = null;
  const put = (i: number, r: HourRecord) => {
    hours[i] = { ...r, orig: hours[i]?.orig ?? hours[i]?.cls, adj: o.op };
    changed++;
  };

  if (o.op === "known_total") {
    const gaps = idx.filter((i) => missing(hours[i] as HourRecord));
    const diff = (o.value as number) - kwhBefore;
    if (gaps.length === 0) warning = "No gap or dropout hours in this range to fill.";
    else if (diff < 0)
      warning = `The known total is ${(-diff).toFixed(2)} kWh below what was measured in the range.`;
    else {
      const each = diff / gaps.length;
      for (const i of gaps) {
        const r = hours[i] as HourRecord;
        put(i, { ...r, kwh: each, cls: "ok", included: true });
      }
    }
  } else {
    for (const i of idx) {
      const r = hours[i] as HourRecord;
      if (o.op === "set") put(i, { ...r, kwh: o.value as number, cls: "ok", included: true });
      else if (o.op === "real_zero") {
        if (missing(r)) put(i, { ...r, kwh: 0, cls: "ok", included: true });
      } else if (o.op === "scale") {
        if (isCleaned(r)) put(i, { ...r, kwh: ((r.kwh as number) * (o.value as number)) / 100 });
      } else if (o.op === "exclude") {
        if (r.kwh !== null && (r.included || isCleaned(r))) put(i, { ...r, included: false });
      }
    }
    if (changed === 0)
      warning =
        o.op === "real_zero"
          ? "No gap or dropout hours in this range."
          : "No hours with a value in this range.";
  }
  if (idx.length === 0) warning = "The range is outside the data.";
  return {
    id: o.id,
    hours: changed,
    kwhBefore,
    kwhAfter: sumCounted(idx.map((i) => hours[i] as HourRecord)),
    warning,
  };
}

/** Apply overrides in order; returns the adjusted hours and what each override did. */
export function applyOverrides(
  hours: readonly HourRecord[],
  overrides: readonly Override[],
): { hours: HourRecord[]; effects: OverrideEffect[] } {
  const out = [...hours];
  const effects = overrides.map((o) => applyOne(out, o));
  return { hours: out, effects };
}

function rawLayer(hours: readonly HourRecord[]): HourRecord[] {
  return hours.map((r) =>
    r.cls === "gap" || r.kwh === null ? r : { ...r, orig: r.cls, cls: "ok", included: true },
  );
}

function calibrate(hours: readonly HourRecord[], factor: number): HourRecord[] {
  if (factor === 1) return [...hours];
  return hours.map((r) => (r.kwh === null ? r : { ...r, kwh: r.kwh * factor }));
}

export interface LayerOptions {
  overrides?: readonly Override[];
  calibrationFactor?: number;
}

/** The hours of a layer, from the stored (cleaned) hours. */
export function applyLayer(
  cleaned: readonly HourRecord[],
  layer: Layer,
  opts: LayerOptions = {},
): HourRecord[] {
  if (layer === "raw") return rawLayer(cleaned);
  if (layer === "cleaned") return [...cleaned];
  const adjusted = applyOverrides(cleaned, opts.overrides ?? []).hours;
  if (layer === "adjusted") return adjusted;
  return calibrate(adjusted, opts.calibrationFactor ?? 1);
}

export interface LayerTotals {
  measuredKwh: number;
  countedHours: number;
}

export interface LayerChangeMonth {
  /** YYYY-MM (device month). */
  month: string;
  raw: LayerTotals;
  cleaned: LayerTotals;
  adjusted: LayerTotals;
  calibrated: LayerTotals;
}

export interface LayerChanges {
  totals: Record<Layer, LayerTotals>;
  months: LayerChangeMonth[];
  effects: OverrideEffect[];
  calibrationFactor: number;
}

function totalsByMonth(hours: readonly HourRecord[]) {
  const m = new Map<string, LayerTotals>();
  const all: LayerTotals = { measuredKwh: 0, countedHours: 0 };
  for (const r of hours) {
    if (!counted(r)) continue;
    const k = r.deviceText.slice(0, 7);
    const t = m.get(k) ?? { measuredKwh: 0, countedHours: 0 };
    t.measuredKwh += r.kwh as number;
    t.countedHours++;
    all.measuredKwh += r.kwh as number;
    all.countedHours++;
    m.set(k, t);
  }
  return { m, all };
}

/** "What changed?": counted totals per layer, by month, plus each override's effect. */
export function layerChanges(
  cleaned: readonly HourRecord[],
  opts: LayerOptions = {},
): LayerChanges {
  const factor = opts.calibrationFactor ?? 1;
  const { hours: adjusted, effects } = applyOverrides(cleaned, opts.overrides ?? []);
  const layers: Record<Layer, readonly HourRecord[]> = {
    raw: rawLayer(cleaned),
    cleaned,
    adjusted,
    calibrated: calibrate(adjusted, factor),
  };
  const per = Object.fromEntries(
    Object.entries(layers).map(([k, hs]) => [k, totalsByMonth(hs)]),
  ) as Record<Layer, ReturnType<typeof totalsByMonth>>;
  const months = [...new Set(cleaned.map((r) => r.deviceText.slice(0, 7)))].sort();
  const zero = { measuredKwh: 0, countedHours: 0 };
  return {
    totals: {
      raw: per.raw.all,
      cleaned: per.cleaned.all,
      adjusted: per.adjusted.all,
      calibrated: per.calibrated.all,
    },
    months: months.map((month) => ({
      month,
      raw: per.raw.m.get(month) ?? zero,
      cleaned: per.cleaned.m.get(month) ?? zero,
      adjusted: per.adjusted.m.get(month) ?? zero,
      calibrated: per.calibrated.m.get(month) ?? zero,
    })),
    effects,
    calibrationFactor: factor,
  };
}
