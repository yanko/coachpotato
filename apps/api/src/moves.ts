/**
 * EFC-9: the per-month figures an import may move (coach-house cost and kWh, with provenance),
 * snapshotted before and after a commit so the summary can list what changed and why.
 */
import { type MonthFigures, type MovedFigure, movedFigures } from "@coachpotato/core";
import { coachReport } from "./coach.ts";
import type { Db } from "./db/index.ts";

export function monthFigures(db: Db): Record<string, MonthFigures> {
  const r = coachReport(db, { by: "month" });
  if (!r.available) return {};
  return Object.fromEntries(
    r.statement.rows.map((row) => [
      row.key,
      {
        costCad: row.totalCad,
        costKind: row.costProvenance === "billed" ? "billed" : "estimated",
        kwh: row.kwh,
        measuredKwh: row.kwhBySource.measured,
        meterFillKwh: row.kwhBySource.meter,
        patternFillKwh: row.kwhBySource.pattern,
        methods: row.methods,
      } satisfies MonthFigures,
    ]),
  );
}

export interface ImportMoves {
  moved: MovedFigure[];
  newMonths: string[];
}

/** One sentence for the import summary, or "" when nothing moved. */
export function describeMoves(m: ImportMoves): string {
  if (!m.moved.length) return "";
  return `Moved: ${m.moved.map((x) => x.text).join("; ")}.`;
}

export const diffMoves = (
  before: Record<string, MonthFigures>,
  after: Record<string, MonthFigures>,
): ImportMoves => movedFigures(before, after);
