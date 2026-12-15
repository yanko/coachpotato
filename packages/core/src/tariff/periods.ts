import type { LocalParts } from "../time.ts";
import {
  type PercentRow,
  type PeriodDefinition,
  type Plan,
  type PlanPrices,
  type PriceRow,
  RPP_PRICE_SEEDS,
  type Season,
  SUMMER_MONTHS,
  TOU_PERIODS,
  type TouPeriod,
  ULO_PERIODS,
  type UloPeriod,
} from "./seeds.ts";

export interface MonthRange {
  from: number;
  to: number;
}

export function seasonOf(month: number, summer: MonthRange = SUMMER_MONTHS): Season {
  return month >= summer.from && month <= summer.to ? "summer" : "winter";
}

/** Weekend or OEB holiday (observed date) → off-peak all day for TOU. */
export function isWeekendOrHoliday(
  parts: Pick<LocalParts, "date" | "dayOfWeek">,
  holidays: ReadonlySet<string>,
): boolean {
  return parts.dayOfWeek >= 6 || holidays.has(parts.date);
}

export function classifyPeriod<P extends string>(
  def: PeriodDefinition<P>,
  parts: Pick<LocalParts, "date" | "dayOfWeek" | "month" | "hour">,
  holidays: ReadonlySet<string>,
  summer: MonthRange = SUMMER_MONTHS,
): P {
  const season = seasonOf(parts.month, summer);
  const dayType = isWeekendOrHoliday(parts, holidays) ? "weekend_holiday" : "weekday";
  for (const r of def.rules) {
    if (r.season !== "any" && r.season !== season) continue;
    if (r.dayType !== "any" && r.dayType !== dayType) continue;
    if (parts.hour >= r.fromHour && parts.hour < r.toHour) return r.period;
  }
  return def.defaultPeriod;
}

export const classifyTou = (
  parts: LocalParts,
  holidays: ReadonlySet<string>,
  def: PeriodDefinition<TouPeriod> = TOU_PERIODS,
  summer: MonthRange = SUMMER_MONTHS,
): TouPeriod => classifyPeriod(def, parts, holidays, summer);

export const classifyUlo = (
  parts: LocalParts,
  holidays: ReadonlySet<string>,
  def: PeriodDefinition<UloPeriod> = ULO_PERIODS,
  summer: MonthRange = SUMMER_MONTHS,
): UloPeriod => classifyPeriod(def, parts, holidays, summer);

const inRange = (date: string, from: string, to: string | null) =>
  date >= from && (to === null || date <= to);

/** The price row of a plan in effect on a local date (YYYY-MM-DD), if any. */
export function priceRowFor<P extends Plan>(
  plan: P,
  date: string,
  rows: readonly PriceRow[] = RPP_PRICE_SEEDS,
): PriceRow<P> | undefined {
  return rows.find((r) => r.plan === plan && inRange(date, r.effectiveFrom, r.effectiveTo)) as
    | PriceRow<P>
    | undefined;
}

/** Price in ¢/kWh, or null when no row is in effect or the cell needs a price. */
export function priceFor<P extends Plan>(
  plan: P,
  period: keyof PlanPrices[P],
  date: string,
  rows: readonly PriceRow[] = RPP_PRICE_SEEDS,
): number | null {
  const row = priceRowFor(plan, date, rows);
  if (!row) return null;
  return (row.prices[period] as number | null | undefined) ?? null;
}

/** Percentage (OER, HST) in effect on a date, or null. */
export function percentFor(rows: readonly PercentRow[], date: string): number | null {
  return rows.find((r) => inRange(date, r.effectiveFrom, r.effectiveTo))?.percent ?? null;
}
