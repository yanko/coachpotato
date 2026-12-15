/**
 * Plan comparison (BUILD-PROMPT §4.4 item 8): the whole history through TOU, ULO and Tiered,
 * at current or historical prices. Months under the coverage threshold are labelled and kept
 * out of the "complete months" totals that decide the winner.
 */
import type { HourRecord } from "../quality/hourly.ts";
import { DEFAULT_INCOMPLETE_THRESHOLD } from "../quality/summary.ts";
import { type EnergyCostOptions, energyCost, touSplit } from "../tariff/cost.ts";
import { PLANS, type Plan, type PriceRow, RPP_PRICE_SEEDS } from "../tariff/seeds.ts";

export type PlanId = Plan;

/** The start date of the newest TOU price row in effect on `today` (YYYY-MM-DD). */
export function currentPriceDate(
  today: string,
  prices: readonly PriceRow[] = RPP_PRICE_SEEDS,
): string | null {
  const dates = prices
    .filter(
      (r) =>
        r.plan === "tou" &&
        r.effectiveFrom <= today &&
        (r.effectiveTo === null || r.effectiveTo >= today),
    )
    .map((r) => r.effectiveFrom)
    .sort();
  return dates.at(-1) ?? null;
}

export interface PlanTotals {
  kwh: number;
  tou: number;
  ulo: number;
  tiered: number;
}

export interface PlanMonth extends PlanTotals {
  /** YYYY-MM, local pricing month. */
  month: string;
  /** Included hours ÷ hours in the local month. */
  coverage: number;
  incomplete: boolean;
  cheapest: PlanId | null;
  /** kWh by TOU period. */
  touKwh: { off: number; mid: number; on: number };
}

export interface PlanComparison {
  pricesAsOf: string | null;
  basis: "measured" | "cleaned";
  threshold: number;
  months: PlanMonth[];
  /** Every month, all in cents. */
  all: PlanTotals;
  /** Only months with coverage ≥ threshold. */
  complete: PlanTotals & { months: number };
  /** Decided on complete months; null when none are complete or a plan is unpriced. */
  cheapest: PlanId | null;
  /** Tiered with full (unscaled) monthly thresholds, for reference. */
  tieredUnscaled: number;
  unpricedKwh: Record<PlanId, number>;
  touSplit: { off: number; mid: number; on: number };
}

function cheapestOf(t: PlanTotals): PlanId | null {
  const order = PLANS.map((p) => [p, t[p]] as const).sort((a, b) => a[1] - b[1]);
  return order[0]?.[0] ?? null;
}

export function planComparison(
  hours: readonly HourRecord[],
  opts: Omit<EnergyCostOptions, "from" | "to"> & { threshold?: number },
): PlanComparison {
  const threshold = opts.threshold ?? DEFAULT_INCOMPLETE_THRESHOLD;
  const cost = energyCost(hours, opts);
  const tierByMonth = new Map(cost.tiered.months.map((m) => [m.month, m]));
  const months: PlanMonth[] = cost.byMonth.map((m) => {
    const t = tierByMonth.get(m.month);
    const coverage = t?.factor ?? 0;
    const row = {
      month: m.month,
      kwh: m.kwh,
      tou: m.touCents,
      ulo: m.uloCents,
      tiered: t?.scaledCents ?? 0,
      coverage,
      incomplete: coverage < threshold,
      touKwh: { off: m.touKwh.off ?? 0, mid: m.touKwh.mid ?? 0, on: m.touKwh.on ?? 0 },
    };
    return { ...row, cheapest: cheapestOf(row) };
  });
  const sumOf = (rows: PlanMonth[]): PlanTotals =>
    rows.reduce(
      (s, r) => ({
        kwh: s.kwh + r.kwh,
        tou: s.tou + r.tou,
        ulo: s.ulo + r.ulo,
        tiered: s.tiered + r.tiered,
      }),
      { kwh: 0, tou: 0, ulo: 0, tiered: 0 },
    );
  const completeRows = months.filter((m) => !m.incomplete);
  const complete = { ...sumOf(completeRows), months: completeRows.length };
  const unpricedKwh = {
    tou: cost.tou.unpricedKwh,
    ulo: cost.ulo.unpricedKwh,
    tiered: cost.tiered.unpricedKwh,
  };
  const anyUnpriced = Object.values(unpricedKwh).some((v) => v > 0);
  return {
    pricesAsOf: opts.pricesAsOf ?? null,
    basis: opts.basis ?? "measured",
    threshold,
    months,
    all: {
      kwh: cost.kwh,
      tou: cost.tou.cents,
      ulo: cost.ulo.cents,
      tiered: cost.tiered.scaledCents,
    },
    complete,
    cheapest: complete.months > 0 && !anyUnpriced ? cheapestOf(complete) : null,
    tieredUnscaled: cost.tiered.unscaledCents,
    unpricedKwh,
    touSplit: touSplit(cost),
  };
}
