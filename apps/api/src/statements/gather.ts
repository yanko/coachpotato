/**
 * Gather StatementInput / StatementDoc from the coach statement engine (TS-1, TS-2, TS-6).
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
import { getSetting } from "../settings.ts";
import { dailyCoachKwh } from "./daily.ts";

export class StatementGatherError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "StatementGatherError";
    this.statusCode = statusCode;
  }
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

/**
 * Build the live document for a period. Uses the same coachReport total as `/api/coach`
 * for the same from/to (and bill grouping when kind is bill).
 */
export function gatherStatementDoc(
  db: Db,
  p: GatherParams,
): {
  doc: StatementDoc;
  input: StatementInput;
  figures: CostRow;
  coachTotalCad: number;
} {
  const fixed = p.fixedCharge ?? (getSetting(db, "coach.fixedCharge") as FixedChargeChoice);
  const by = p.kind === "bill" ? "bill" : "month";
  const report = coachReport(db, {
    from: p.period.from,
    to: p.period.to,
    by,
    fixedCharge: fixed,
  });
  if (!report.available) throw new StatementGatherError(report.reason, 400);

  const figures = report.statement.total;
  if (!figures.from || !figures.to) {
    throw new StatementGatherError("No coach-house readings in this period.", 400);
  }

  // Re-load with a wide window for 13-month bars and comparisons (same rates / gap setting).
  const endYm = p.period.to.slice(0, 7);
  const months = monthsEnding(endYm);
  const wideFrom = monthRange(months[0] as string).from;
  const wide = coachReport(db, {
    from: wideFrom,
    to: p.period.to,
    by: "month",
    fixedCharge: fixed,
  });
  if (!wide.available) throw new StatementGatherError(wide.reason, 400);

  const monthlyRows = new Map(
    (wide.mainHouse?.monthly ?? []).map((m) => [
      m.month,
      { kwh: m.coachKwh, estimated: m.estimatedKwh > 0.0005 },
    ]),
  );
  // Fall back to statement rows when main-house series isn't available (no meter).
  for (const r of wide.statement.rows) {
    if (!monthlyRows.has(r.key) && /^\d{4}-\d{2}$/.test(r.key)) {
      monthlyRows.set(r.key, {
        kwh: r.kwh,
        estimated: r.kwhBySource.meter + r.kwhBySource.pattern > 0.0005,
      });
    }
  }
  const monthly = months.map((month) => {
    const hit = monthlyRows.get(month);
    return {
      month,
      kwh: hit ? hit.kwh : null,
      estimated: hit?.estimated ?? false,
    };
  });

  const daily = dailyCoachKwh(db, p.period.from, p.period.to);

  const billRanges =
    report.billsAvailable && "statement" in report
      ? (
          coachReport(db, { by: "bill", fixedCharge: fixed }) as Extract<
            ReturnType<typeof coachReport>,
            { available: true }
          >
        ).statement.rows.map((r) => ({ from: r.from, to: r.to }))
      : [];

  const prev = previousRange(p.kind, p.period, billRanges);
  const ly = lastYearRange(p.period);
  const prevKwh = kwhFromMonthly(monthlyRows, prev);
  const lyKwh = kwhFromMonthly(monthlyRows, ly);
  // Prefer a direct coach total for comparison windows when they fall outside the 13-month set.
  const previous = {
    ...prev,
    kwh: prevKwh ?? kwhViaCoach(db, prev, fixed),
  };
  const lastYear = {
    ...ly,
    kwh: lyKwh ?? kwhViaCoach(db, ly, fixed),
  };

  const bills = overlappingBills(db, p.period, figures);

  const issuerName = getSetting(db, "statements.issuerName").trim() || null;
  const tenantName = getSetting(db, "statements.tenantName").trim() || null;
  const input: StatementInput = {
    status: p.status,
    number: p.number,
    issueDate: p.issueDate,
    dueDate: p.dueDate,
    kind: p.kind,
    period: p.period,
    issuer: {
      name: issuerName,
      address: getSetting(db, "statements.issuerAddress"),
      contact: getSetting(db, "statements.issuerContact"),
    },
    tenant: {
      name: tenantName,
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
    daily,
    previous,
    lastYear,
    bills,
    clampName: report.clamp.name,
    gapEstimation: report.estimate,
    adjustments: p.adjustments ?? [],
  };
  const doc = buildStatementDoc(input);
  return { doc, input, figures, coachTotalCad: figures.totalCad };
}

function kwhFromMonthly(
  monthly: Map<string, { kwh: number; estimated: boolean }>,
  r: DateRange,
): number | null {
  // Only when the range is exactly one calendar month.
  if (r.from.slice(0, 7) === r.to.slice(0, 7) && r.from.endsWith("-01")) {
    const last = Temporal.PlainYearMonth.from(r.from.slice(0, 7)).daysInMonth;
    if (r.to === `${r.from.slice(0, 7)}-${String(last).padStart(2, "0")}`) {
      return monthly.get(r.from.slice(0, 7))?.kwh ?? null;
    }
  }
  return null;
}

function kwhViaCoach(db: Db, r: DateRange, fixed: FixedChargeChoice): number | null {
  const rep = coachReport(db, { from: r.from, to: r.to, by: "month", fixedCharge: fixed });
  if (!rep.available || !rep.statement.total.kwh) return null;
  return rep.statement.total.kwh;
}

function overlappingBills(db: Db, period: DateRange, figures: CostRow) {
  const rep = coachReport(db, { by: "bill" });
  if (!rep.available || !rep.billsAvailable) return [];
  // Bill rows from the coach statement for bills that intersect the period.
  return rep.statement.rows
    .filter((r) => r.from <= period.to && r.to >= period.from)
    .map((r) => {
      // Share of this statement's total attributable isn't per-bill in CostRow; charge the
      // overlapping bill row's total when the statement period equals the bill, else scale by kWh.
      const chargedCad =
        r.from === period.from && r.to === period.to
          ? figures.totalCad
          : figures.kwh > 0
            ? figures.totalCad * (r.kwh / figures.kwh)
            : 0;
      return {
        from: r.from,
        to: r.to,
        accountTotalCad: null as number | null,
        chargedCad,
      };
    });
}

/** Recompute an issued statement's figures for true-up (TS-4). */
export function recomputeIssued(
  db: Db,
  issued: {
    kind: PeriodKind;
    period: DateRange;
    fixedCharge: FixedChargeChoice | null;
    number: string;
    figures: IssuedFigures;
  },
): { lines: ReturnType<typeof lineValues>; totalCad: number; billedShare: number } {
  const fixed = issued.fixedCharge ?? (getSetting(db, "coach.fixedCharge") as FixedChargeChoice);
  const by = issued.kind === "bill" ? "bill" : "month";
  const report = coachReport(db, {
    from: issued.period.from,
    to: issued.period.to,
    by,
    fixedCharge: fixed,
  });
  if (!report.available) {
    return {
      lines: issued.figures.lines,
      totalCad: issued.figures.totalCents / 100,
      billedShare: issued.figures.billedShare,
    };
  }
  const total = report.statement.total;
  return {
    lines: lineValues(total),
    totalCad: total.totalCad,
    billedShare: total.billedShare,
  };
}

export function computeTrueUps(
  db: Db,
  earlier: {
    number: string;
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
    const now = recomputeIssued(db, e);
    const adj = trueUp(e.figures, e.carried, now);
    if (adj) out.push(adj);
  }
  return out;
}

export function parseFixedChargeJson(json: string | null): FixedChargeChoice | null {
  if (!json) return null;
  const parsed = CoachFixedCharge.safeParse(JSON.parse(json));
  return parsed.success ? parsed.data : null;
}
