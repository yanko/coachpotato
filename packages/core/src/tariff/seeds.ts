/**
 * Seed data (BUILD-PROMPT §5, CONTEXT §4). Only the values given there; unverified cells are
 * `null` ("needs price"). Every value is editable in the UI later (Phase 4).
 */

export const PLANS = ["tou", "ulo", "tiered"] as const;
export type Plan = (typeof PLANS)[number];

export type TouPeriod = "off" | "mid" | "on";
export type UloPeriod = "ultra_low" | "off" | "mid" | "on";
export type TierPeriod = "tier1" | "tier2";
export type Period = TouPeriod | UloPeriod | TierPeriod;

export type PlanPrices = {
  tou: Record<TouPeriod, number | null>;
  ulo: Record<UloPeriod, number | null>;
  tiered: Record<TierPeriod, number | null>;
};

export interface PriceRow<P extends Plan = Plan> {
  plan: P;
  /** Inclusive local date YYYY-MM-DD. */
  effectiveFrom: string;
  /** Inclusive local date, or null when open-ended. */
  effectiveTo: string | null;
  /** ¢/kWh; null = needs price. */
  prices: PlanPrices[P];
  verified: boolean;
  source: string;
}

const OEB_2026 = "OEB RPP price announcement, 2026-10-16 (per BUILD-PROMPT §5.1)";
const BRIEF = "BUILD-PROMPT §5.1";

export const RPP_PRICE_SEEDS: PriceRow[] = [
  {
    plan: "tou",
    effectiveFrom: "2026-11-01",
    effectiveTo: "2027-10-31",
    prices: { off: 9.1, mid: 14.6, on: 18.9 },
    verified: true,
    source: OEB_2026,
  },
  {
    plan: "ulo",
    effectiveFrom: "2026-11-01",
    effectiveTo: "2027-10-31",
    prices: { ultra_low: 3.7, off: 9.1, mid: 14.6, on: 37.7 },
    verified: true,
    source: OEB_2026,
  },
  {
    plan: "tiered",
    effectiveFrom: "2026-11-01",
    effectiveTo: "2027-10-31",
    prices: { tier1: 11.2, tier2: 13.2 },
    verified: true,
    source: OEB_2026,
  },

  {
    plan: "tou",
    effectiveFrom: "2025-11-01",
    effectiveTo: "2026-10-31",
    prices: { off: 9.8, mid: 15.7, on: 20.3 },
    verified: true,
    source: BRIEF,
  },
  {
    plan: "ulo",
    effectiveFrom: "2025-11-01",
    effectiveTo: "2026-10-31",
    prices: { ultra_low: 3.9, off: 9.8, mid: 15.7, on: 39.1 },
    verified: true,
    source: BRIEF,
  },
  {
    plan: "tiered",
    effectiveFrom: "2025-11-01",
    effectiveTo: "2026-10-31",
    prices: { tier1: null, tier2: null },
    verified: false,
    source: `${BRIEF}: needs price`,
  },

  {
    plan: "tou",
    effectiveFrom: "2024-11-01",
    effectiveTo: "2025-10-31",
    prices: { off: 7.6, mid: 12.2, on: 15.8 },
    verified: false,
    source: `${BRIEF}: likely (matches the old spreadsheet)`,
  },
  {
    plan: "ulo",
    effectiveFrom: "2024-11-01",
    effectiveTo: "2025-10-31",
    prices: { ultra_low: null, off: null, mid: null, on: null },
    verified: false,
    source: `${BRIEF}: needs price`,
  },
  {
    plan: "tiered",
    effectiveFrom: "2024-11-01",
    effectiveTo: "2025-10-31",
    prices: { tier1: null, tier2: null },
    verified: false,
    source: `${BRIEF}: needs price`,
  },
];

export type Season = "summer" | "winter";
export type DayType = "weekday" | "weekend_holiday" | "any";

export interface PeriodRule<P extends string = string> {
  season: Season | "any";
  dayType: DayType;
  /** Local hour, inclusive. */
  fromHour: number;
  /** Local hour, exclusive. */
  toHour: number;
  period: P;
}

export interface PeriodDefinition<P extends string = string> {
  plan: Plan;
  effectiveFrom: string;
  /** Applies when no rule matches. */
  defaultPeriod: P;
  rules: PeriodRule<P>[];
}

/** BUILD-PROMPT §5.2. Weekends and OEB holidays fall through to the default (off-peak). */
export const TOU_PERIODS: PeriodDefinition<TouPeriod> = {
  plan: "tou",
  effectiveFrom: "2000-01-01",
  defaultPeriod: "off",
  rules: [
    { season: "winter", dayType: "weekday", fromHour: 7, toHour: 11, period: "on" },
    { season: "winter", dayType: "weekday", fromHour: 11, toHour: 17, period: "mid" },
    { season: "winter", dayType: "weekday", fromHour: 17, toHour: 19, period: "on" },
    { season: "summer", dayType: "weekday", fromHour: 7, toHour: 11, period: "mid" },
    { season: "summer", dayType: "weekday", fromHour: 11, toHour: 17, period: "on" },
    { season: "summer", dayType: "weekday", fromHour: 17, toHour: 19, period: "mid" },
  ],
};

export const ULO_PERIODS: PeriodDefinition<UloPeriod> = {
  plan: "ulo",
  effectiveFrom: "2000-01-01",
  defaultPeriod: "off",
  rules: [
    { season: "any", dayType: "any", fromHour: 23, toHour: 24, period: "ultra_low" },
    { season: "any", dayType: "any", fromHour: 0, toHour: 7, period: "ultra_low" },
    { season: "any", dayType: "weekday", fromHour: 7, toHour: 16, period: "mid" },
    { season: "any", dayType: "weekday", fromHour: 16, toHour: 21, period: "on" },
    { season: "any", dayType: "weekday", fromHour: 21, toHour: 23, period: "mid" },
  ],
};

/** Summer = May 1 – Oct 31 (months 5–10). */
export const SUMMER_MONTHS = { from: 5, to: 10 } as const;

export const TIER_THRESHOLDS_KWH: Record<Season, number> = { winter: 1000, summer: 600 };

export interface PercentRow {
  effectiveFrom: string;
  effectiveTo: string | null;
  percent: number;
  source: string;
}

export const OER_SEEDS: PercentRow[] = [
  { effectiveFrom: "2025-11-01", effectiveTo: "2026-10-31", percent: 23.5, source: BRIEF },
  { effectiveFrom: "2026-11-01", effectiveTo: null, percent: 15.7, source: BRIEF },
];

export const HST_SEEDS: PercentRow[] = [
  { effectiveFrom: "2000-01-01", effectiveTo: null, percent: 13, source: BRIEF },
];
