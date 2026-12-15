/**
 * Tiered threshold proration (SPEC TAR-5).
 * - Billing cycles: threshold = Σ over calendar-month parts of (season threshold × days in
 *   part ÷ days in that month); tiers are applied once to the cycle's total kWh.
 * - Analytics (calendar months): threshold × measured hours ÷ hours in the month.
 */
import { seasonOf } from "./periods.ts";
import { type Season, TIER_THRESHOLDS_KWH } from "./seeds.ts";

export const TIER_PRORATIONS = ["calendar_month_parts", "daily"] as const;
export type TierProration = (typeof TIER_PRORATIONS)[number];

export interface CyclePart {
  /** YYYY-MM */
  month: string;
  season: Season;
  days: number;
  threshold: number;
}

/**
 * Prorated tier threshold for a billing cycle [start, end] (inclusive local dates).
 * `daily` spreads the monthly threshold as threshold × 12 ÷ days-in-year per day.
 */
export function cycleThreshold(
  start: string,
  endInclusive: string,
  method: TierProration = "calendar_month_parts",
  thresholds: Record<Season, number> = TIER_THRESHOLDS_KWH,
): { threshold: number; parts: CyclePart[] } {
  const from = Temporal.PlainDate.from(start);
  const to = Temporal.PlainDate.from(endInclusive);
  if (Temporal.PlainDate.compare(from, to) > 0) throw new RangeError("Cycle ends before it starts");
  const parts: CyclePart[] = [];
  let d = from;
  while (Temporal.PlainDate.compare(d, to) <= 0) {
    const ym = d.toPlainYearMonth();
    const monthEnd = ym.toPlainDate({ day: ym.daysInMonth });
    const partEnd = Temporal.PlainDate.compare(monthEnd, to) < 0 ? monthEnd : to;
    const days = d.until(partEnd).days + 1;
    const season = seasonOf(d.month);
    const threshold =
      method === "daily"
        ? (thresholds[season] * 12 * days) / d.daysInYear
        : (thresholds[season] * days) / ym.daysInMonth;
    parts.push({ month: ym.toString(), season, days, threshold });
    d = partEnd.add({ days: 1 });
  }
  return { threshold: parts.reduce((t, p) => t + p.threshold, 0), parts };
}

export interface TieredCost {
  cents: number;
  tier1Kwh: number;
  tier2Kwh: number;
}

/** Apply two-tier pricing once to a total. Prices in ¢/kWh. */
export function tieredCost(
  kwh: number,
  threshold: number,
  tier1: number,
  tier2: number,
): TieredCost {
  const tier1Kwh = Math.min(kwh, threshold);
  const tier2Kwh = Math.max(0, kwh - threshold);
  return { cents: tier1Kwh * tier1 + tier2Kwh * tier2, tier1Kwh, tier2Kwh };
}

/** Analytics scaling factor for a calendar month: measured ÷ calendar hours, capped at 1. */
export function coverageFactor(includedHours: number, hoursInMonth: number): number {
  if (hoursInMonth <= 0) throw new RangeError("hoursInMonth must be positive");
  return Math.min(1, includedHours / hoursInMonth);
}
