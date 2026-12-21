/**
 * Gather a StatementDoc from the coach statement engine (TS-1, TS-2, TS-6): every figure comes
 * from `coachReport`, the same function behind `/api/coach`.
 */
import {
  type Adjustment,
  buildStatementDoc,
  type CostRow,
  type DateRange,
  type FixedChargeChoice,
  type IssuedFigures,
  lastYearRange,
  lineValues,
  monthRange,
  monthsEnding,
  type PeriodKind,
  previousRange,
  type StatementDoc,
  type StatementInput,
  trueUp,
} from "@coachpotato/core";
import { CoachFixedCharge } from "@coachpotato/schema";
import { coachReport } from "../coach.ts";
import type { Db } from "../db/index.ts";
import { meterSensor } from "../load.ts";
import { loadBills } from "../routes/bills.ts";
import { getSetting } from "../settings.ts";

export class StatementGatherError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "StatementGatherError";
    this.statusCode = statusCode;
  }
}

/** TS-6: a statement charges no share of the fixed monthly charge unless its draft says so. */
export const NOT_CHARGED: FixedChargeChoice = { mode: "not_included" };
export const fixedOf = (f: FixedChargeChoice | null | undefined): FixedChargeChoice =>
  f ?? NOT_CHARGED;

/** The meter's Hydro One bill periods as inclusive date ranges, oldest first. */
export function billPeriods(db: Db): (DateRange & { totalCad: number | null })[] {
  const meter = meterSensor(db);
  if (!meter) return [];
  return loadBills(db, meter.id).map((b) => ({
    from: b.periodStart,
    to: Temporal.PlainDate.from(b.periodEnd).subtract({ days: 1 }).toString(),
    totalCad: b.totalCad,
  }));
}

export interface GatherParams {
  kind: PeriodKind;
  period: DateRange;
  fixedCharge?: FixedChargeChoice | null;
  status: StatementInput["status"];
  number: string;
  issueDate: string;
  dueDate: string;
  adjustments?: Adjustment[];
}

const minDate = (...d: string[]) => [...d].sort()[0] as string;

/** kWh in a range from a daily series; null when no day in it has data. */
function kwhIn(daily: readonly { date: string; kwh: number | null }[], r: DateRange) {
  let any = false;
  let sum = 0;
  for (const d of daily)
    if (d.date >= r.from && d.date <= r.to && d.kwh !== null) {
      any = true;
      sum += d.kwh;
    }
  return any ? sum : null;
}

/** Build the live document for a period. Its total is `/api/coach`'s for the same query. */
export function gatherStatementDoc(
  db: Db,
  p: GatherParams,
): { doc: StatementDoc; figures: CostRow; coachTotalCad: number } {
  const fixed = fixedOf(p.fixedCharge);
  const by = p.kind === "bill" ? "bill" : "month";
  const report = coachReport(db, {
    from: p.period.from,
    to: p.period.to,
    by,
    fixedCharge: fixed,
    daily: true,
  });
  if (!report.available) throw new StatementGatherError(report.reason, 400);
  const figures = report.statement.total;
  if (!figures.from || figures.kwh <= 0)
    throw new StatementGatherError("No coach-house readings in this period.", 400);

  // One wide monthly report for the 13-month bars and both comparisons: same hours, same
  // gap setting, so a comparison period's kWh is what the Coach page shows for it.
  const bills = billPeriods(db);
  const months = monthsEnding(p.period.to.slice(0, 7));
  const prev = previousRange(p.kind, p.period, bills);
  const ly = lastYearRange(p.period);
  const wide = coachReport(db, {
    from: minDate(monthRange(months[0] as string).from, prev.from, ly.from),
    to: p.period.to,
    by: "month",
    fixedCharge: fixed,
    daily: true,
  });
  if (!wide.available) throw new StatementGatherError(wide.reason, 400);
  const wideDaily = wide.daily ?? [];
  const rows = new Map(wide.statement.rows.map((r) => [r.key, r]));
  // A month is partial when fewer of its days have data than it has days (the first month
  // of the data, a month cut by the period's end, whole days the monitor missed).
  const daysWithData = new Map<string, number>();
  for (const d of wideDaily)
    if (d.kwh !== null)
      daysWithData.set(d.date.slice(0, 7), (daysWithData.get(d.date.slice(0, 7)) ?? 0) + 1);
  const monthly = months.map((month) => {
    const r = rows.get(month);
    const kwh = r && r.kwh > 0 ? r.kwh : null;
    return {
      month,
      kwh,
      estimated: !!r && r.kwhBySource.meter + r.kwhBySource.pattern > 0.0005,
      partial:
        kwh !== null &&
        (daysWithData.get(month) ?? 0) < Temporal.PlainYearMonth.from(month).daysInMonth,
    };
  });

  // The Hydro One bills the period touches, and the usage charged for the days inside each.
  const touched = bills.filter((b) => b.from <= p.period.to && b.to >= p.period.from);
  const perBill = touched.length
    ? by === "bill"
      ? report.statement.rows
      : (() => {
          const r = coachReport(db, {
            from: p.period.from,
            to: p.period.to,
            by: "bill",
            fixedCharge: fixed,
          });
          return r.available ? r.statement.rows : [];
        })()
    : [];
  const billRows = touched.map((b) => ({
    from: b.from,
    to: b.to,
    accountTotalCad: b.totalCad,
    chargedCad: perBill.find((r) => r.key === b.from)?.usageAllInCad ?? 0,
  }));
  const unbilledCad = figures.usageAllInCad - billRows.reduce((s, b) => s + b.chargedCad, 0);

  const input: StatementInput = {
    status: p.status,
    number: p.number,
    issueDate: p.issueDate,
    dueDate: p.dueDate,
    kind: p.kind,
    period: p.period,
    issuer: {
      name: getSetting(db, "statements.issuerName").trim() || null,
      address: getSetting(db, "statements.issuerAddress"),
      contact: getSetting(db, "statements.issuerContact"),
    },
    tenant: {
      name: getSetting(db, "statements.tenantName").trim() || null,
      unit: getSetting(db, "statements.tenantUnit"),
      address: getSetting(db, "statements.tenantAddress"),
    },
    basis: getSetting(db, "statements.basis"),
    payment: getSetting(db, "statements.payment"),
    hst: {
      mode: getSetting(db, "statements.hstMode"),
      number: getSetting(db, "statements.hstNumber").trim() || null,
    },
    fixedCharge: fixed,
    figures,
    monthly,
    daily: report.daily ?? [],
    previous: { ...prev, kwh: kwhIn(wideDaily, prev) },
    lastYear: { ...ly, kwh: kwhIn(wideDaily, ly) },
    bills: billRows,
    unbilledCad,
    clampName: report.clamp.name,
    gapEstimation: report.estimate,
    adjustments: p.adjustments ?? [],
  };
  return { doc: buildStatementDoc(input), figures, coachTotalCad: figures.totalCad };
}

/** Recompute an issued statement's figures with its stored parameters (TS-4). */
export function recomputeIssued(
  db: Db,
  issued: {
    kind: PeriodKind;
    period: DateRange;
    fixedCharge: FixedChargeChoice | null;
    figures: IssuedFigures;
  },
): { lines: ReturnType<typeof lineValues>; totalCad: number; billedShare: number } {
  const report = coachReport(db, {
    from: issued.period.from,
    to: issued.period.to,
    by: issued.kind === "bill" ? "bill" : "month",
    fixedCharge: fixedOf(issued.fixedCharge),
  });
  // No data any more (cleared): nothing to adjust, rather than refunding everything.
  if (!report.available || report.statement.total.kwh <= 0)
    return {
      lines: issued.figures.lines,
      totalCad: issued.figures.totalCents / 100,
      billedShare: issued.figures.billedShare,
    };
  const total = report.statement.total;
  return { lines: lineValues(total), totalCad: total.totalCad, billedShare: total.billedShare };
}

export function computeTrueUps(
  db: Db,
  earlier: {
    kind: PeriodKind;
    period: DateRange;
    fixedCharge: FixedChargeChoice | null;
    figures: IssuedFigures;
    /** Adjustments already carried by later non-void statements. */
    carried: Adjustment[];
  }[],
): Adjustment[] {
  const out: Adjustment[] = [];
  for (const e of earlier) {
    const adj = trueUp(e.figures, e.carried, recomputeIssued(db, e));
    if (adj) out.push(adj);
  }
  return out;
}

export function parseFixedChargeJson(json: string | null): FixedChargeChoice | null {
  if (!json) return null;
  const parsed = CoachFixedCharge.safeParse(JSON.parse(json));
  return parsed.success ? parsed.data : null;
}
