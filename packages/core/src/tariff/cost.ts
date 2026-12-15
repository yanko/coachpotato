/**
 * Energy (commodity) cost of an hourly series under TOU, ULO and Tiered.
 * Delivery, regulatory, OER and HST lines belong to the bill calculator (Phase 6).
 */
import type { HourRecord } from "../quality/hourly.ts";
import { isCleaned } from "../quality/summary.ts";
import { type ClockArg, hoursInLocalMonth, pricingParts } from "../time.ts";
import { classifyTou, classifyUlo, type MonthRange, priceFor, seasonOf } from "./periods.ts";
import {
  type PeriodDefinition,
  type PriceRow,
  RPP_PRICE_SEEDS,
  type Season,
  SUMMER_MONTHS,
  TIER_THRESHOLDS_KWH,
  TOU_PERIODS,
  type TouPeriod,
  ULO_PERIODS,
  type UloPeriod,
} from "./seeds.ts";
import { coverageFactor, tieredCost } from "./tiered.ts";

export interface EnergyCostOptions {
  clockMode: ClockArg;
  /** Observed OEB holiday dates. */
  holidays: ReadonlySet<string>;
  /** Price every hour at the prices in effect on this date (e.g. "current prices"). */
  pricesAsOf?: string;
  prices?: readonly PriceRow[];
  /** `measured` (default) = included hours; `cleaned` = suspect edges too. */
  basis?: "measured" | "cleaned";
  /** Inclusive device-time range filter, `YYYY-MM-DD HH:MM`. */
  from?: string;
  to?: string;
  tierThresholds?: Record<Season, number>;
  /** Period rules and seasons (editable in Settings); default to the §5.2 seeds. */
  touPeriods?: PeriodDefinition<TouPeriod>;
  uloPeriods?: PeriodDefinition<UloPeriod>;
  summerMonths?: MonthRange;
}

/** How one counted hour was priced (the Excel export's Hourly sheet). */
export interface PricedHour {
  deviceText: string;
  kwh: number;
  season: Season;
  weekendOrHoliday: boolean;
  touPeriod: TouPeriod;
  /** ¢/kWh, or null when unpriced. */
  touPrice: number | null;
  uloPeriod: UloPeriod;
  uloPrice: number | null;
}

export interface PeriodTotal {
  kwh: number;
  cents: number;
}

export interface PlanCost {
  cents: number;
  byPeriod: Record<string, PeriodTotal>;
  /** kWh that could not be priced (no row in effect, or a `null` price). */
  unpricedKwh: number;
}

export interface TieredMonth {
  month: string;
  kwh: number;
  includedHours: number;
  hoursInMonth: number;
  factor: number;
  threshold: number;
  scaledCents: number;
  unscaledCents: number;
  priced: boolean;
}

/** TOU and ULO per local pricing month (YYYY-MM), so they line up with `tiered.months`. */
export interface MonthPlanCents {
  month: string;
  kwh: number;
  touCents: number;
  uloCents: number;
  touKwh: Record<string, number>;
}

export interface EnergyCostResult {
  kwh: number;
  hours: number;
  byMonth: MonthPlanCents[];
  tou: PlanCost;
  ulo: PlanCost;
  tiered: {
    scaledCents: number;
    unscaledCents: number;
    unpricedKwh: number;
    months: TieredMonth[];
  };
}

function addTo(plan: PlanCost, period: string, kwh: number, price: number | null) {
  const t = plan.byPeriod[period] ?? { kwh: 0, cents: 0 };
  plan.byPeriod[period] = t;
  t.kwh += kwh;
  if (price === null) {
    plan.unpricedKwh += kwh;
    return;
  }
  t.cents += kwh * price;
  plan.cents += kwh * price;
}

export function energyCost(
  hours: readonly HourRecord[],
  opts: EnergyCostOptions,
  /** Receives every counted hour with its period and price (for exports). */
  onHour?: (h: PricedHour) => void,
): EnergyCostResult {
  const touDef = opts.touPeriods ?? TOU_PERIODS;
  const uloDef = opts.uloPeriods ?? ULO_PERIODS;
  const summer = opts.summerMonths ?? SUMMER_MONTHS;
  const prices = opts.prices ?? RPP_PRICE_SEEDS;
  const thresholds = opts.tierThresholds ?? TIER_THRESHOLDS_KWH;
  const basis = opts.basis ?? "measured";
  const tou: PlanCost = { cents: 0, byPeriod: {}, unpricedKwh: 0 };
  const ulo: PlanCost = { cents: 0, byPeriod: {}, unpricedKwh: 0 };
  const months = new Map<string, { kwh: number; hours: number; month: number }>();
  const byMonth = new Map<string, MonthPlanCents>();
  let kwh = 0;
  let count = 0;

  for (const r of hours) {
    if (opts.from && r.deviceText < opts.from) continue;
    if (opts.to && r.deviceText > opts.to) continue;
    const use = basis === "measured" ? r.included && r.kwh !== null : isCleaned(r);
    if (!use) continue;
    const v = r.kwh as number;
    const parts = pricingParts(r.deviceText, opts.clockMode);
    const priceDate = opts.pricesAsOf ?? parts.date;
    kwh += v;
    count++;

    const tp = classifyTou(parts, opts.holidays, touDef, summer);
    const tpPrice = priceFor("tou", tp, priceDate, prices);
    addTo(tou, tp, v, tpPrice);
    const up = classifyUlo(parts, opts.holidays, uloDef, summer);
    const upPrice = priceFor("ulo", up, priceDate, prices);
    addTo(ulo, up, v, upPrice);
    onHour?.({
      deviceText: r.deviceText,
      kwh: v,
      season: seasonOf(parts.month, summer),
      weekendOrHoliday: parts.dayOfWeek >= 6 || opts.holidays.has(parts.date),
      touPeriod: tp,
      touPrice: tpPrice,
      uloPeriod: up,
      uloPrice: upPrice,
    });
    const bm = byMonth.get(parts.yearMonth) ?? {
      month: parts.yearMonth,
      kwh: 0,
      touCents: 0,
      uloCents: 0,
      touKwh: {},
    };
    bm.kwh += v;
    bm.touCents += tpPrice === null ? 0 : v * tpPrice;
    bm.uloCents += upPrice === null ? 0 : v * upPrice;
    bm.touKwh[tp] = (bm.touKwh[tp] ?? 0) + v;
    byMonth.set(parts.yearMonth, bm);

    const m = months.get(parts.yearMonth) ?? { kwh: 0, hours: 0, month: parts.month };
    m.kwh += v;
    m.hours++;
    months.set(parts.yearMonth, m);
  }

  const tiered = { scaledCents: 0, unscaledCents: 0, unpricedKwh: 0, months: [] as TieredMonth[] };
  for (const [month, m] of [...months.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const priceDate = opts.pricesAsOf ?? `${month}-01`;
    const t1 = priceFor("tiered", "tier1", priceDate, prices);
    const t2 = priceFor("tiered", "tier2", priceDate, prices);
    const hoursInMonth = hoursInLocalMonth(month, opts.clockMode);
    const factor = coverageFactor(m.hours, hoursInMonth);
    const full = thresholds[seasonOf(m.month, summer)];
    const priced = t1 !== null && t2 !== null;
    const scaledCents = priced ? tieredCost(m.kwh, full * factor, t1, t2).cents : 0;
    const unscaledCents = priced ? tieredCost(m.kwh, full, t1, t2).cents : 0;
    if (!priced) tiered.unpricedKwh += m.kwh;
    tiered.scaledCents += scaledCents;
    tiered.unscaledCents += unscaledCents;
    tiered.months.push({
      month,
      kwh: m.kwh,
      includedHours: m.hours,
      hoursInMonth,
      factor,
      threshold: full * factor,
      scaledCents,
      unscaledCents,
      priced,
    });
  }
  const monthsOut = [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
  return { kwh, hours: count, byMonth: monthsOut, tou, ulo, tiered };
}

/** Share of kWh per TOU period (0–1). */
export function touSplit(cost: EnergyCostResult): Record<"off" | "mid" | "on", number> {
  const k = (p: string) => (cost.tou.byPeriod[p]?.kwh ?? 0) / (cost.kwh || 1);
  return { off: k("off"), mid: k("mid"), on: k("on") };
}
