/**
 * EFC-9: imports never change past numbers silently. The API snapshots a few figures per month
 * before and after an import; this lists the months that moved, from what to what, and why.
 */

export type FigureKind = "measured" | "estimated" | "billed";

/** One month's figures, as the coach-house statement shows them. */
export interface MonthFigures {
  /** Coach-house cost (usage all-in plus its share of the fixed charge, if included). */
  costCad: number;
  costKind: "estimated" | "billed";
  /** Coach-house kWh, gap fills included. */
  kwh: number;
  measuredKwh: number;
  /** kWh filled from the meter and from the weekly pattern. */
  meterFillKwh: number;
  patternFillKwh: number;
  /** The rate methods the month used (e.g. "Fit to 4 bills"), for the reason. */
  methods?: readonly string[];
}

export interface MovedFigure {
  month: string;
  figure: "coach cost" | "coach kWh";
  before: number;
  after: number;
  beforeKind: FigureKind;
  afterKind: FigureKind;
  reason: "billed" | "new readings" | "gap estimate" | "prices or rates" | "no longer billed";
  /** The month's rate methods after the import. */
  methods: string[];
  /** e.g. "Nov 2026 coach cost: $142.00 estimated → $151.00 billed (now billed)". */
  text: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const cad = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" });
const num = new Intl.NumberFormat("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtCad = (x: number) => cad.format(x).replace("CA", "");
const REASON_TEXT: Record<MovedFigure["reason"], string> = {
  billed: "now billed",
  "no longer billed": "no longer billed",
  "new readings": "new clamp readings",
  "gap estimate": "gap estimate changed",
  "prices or rates": "prices or rates changed",
};

/** "rates now: Fit to 4 bills" when the method changed; the plain reason otherwise. */
function why(reason: MovedFigure["reason"], b: MonthFigures, a: MonthFigures): string {
  const was = (b.methods ?? []).join(", ");
  const now = (a.methods ?? []).filter((m) => !m.startsWith("Bill ")).join(", ");
  if (reason === "prices or rates" && now && now !== was) return `rates now: ${now}`;
  return REASON_TEXT[reason];
}

const kwhKind = (f: MonthFigures): FigureKind =>
  f.meterFillKwh + f.patternFillKwh > 0.005 ? "estimated" : "measured";
const changed = (a: number, b: number, eps = 0.005) => Math.abs(a - b) >= eps;

/**
 * Months present before the import whose cost or kWh changed (≥ half a cent / 0.005 kWh), or
 * whose cost changed provenance. Months that are new are counted, not listed.
 */
export function movedFigures(
  before: Readonly<Record<string, MonthFigures>>,
  after: Readonly<Record<string, MonthFigures>>,
): { moved: MovedFigure[]; newMonths: string[] } {
  const moved: MovedFigure[] = [];
  for (const month of Object.keys(before).sort()) {
    const b = before[month] as MonthFigures;
    const a = after[month];
    if (!a) continue;
    const newReadings = changed(a.measuredKwh, b.measuredKwh);
    const fillChanged =
      changed(a.meterFillKwh, b.meterFillKwh) || changed(a.patternFillKwh, b.patternFillKwh);
    if (changed(a.kwh, b.kwh)) {
      const reason = newReadings ? "new readings" : "gap estimate";
      moved.push({
        month,
        figure: "coach kWh",
        before: b.kwh,
        after: a.kwh,
        beforeKind: kwhKind(b),
        afterKind: kwhKind(a),
        reason,
        methods: [...(a.methods ?? [])],
        text: `${monthLabel(month)} coach kWh: ${num.format(b.kwh)} ${kwhKind(b)} → ${num.format(a.kwh)} ${kwhKind(a)} (${REASON_TEXT[reason]})`,
      });
    }
    if (changed(a.costCad, b.costCad) || a.costKind !== b.costKind) {
      const reason: MovedFigure["reason"] =
        a.costKind === "billed" && b.costKind !== "billed"
          ? "billed"
          : b.costKind === "billed" && a.costKind !== "billed"
            ? "no longer billed"
            : newReadings
              ? "new readings"
              : fillChanged
                ? "gap estimate"
                : "prices or rates";
      moved.push({
        month,
        figure: "coach cost",
        before: b.costCad,
        after: a.costCad,
        beforeKind: b.costKind,
        afterKind: a.costKind,
        reason,
        methods: [...(a.methods ?? [])],
        text: `${monthLabel(month)} coach cost: ${fmtCad(b.costCad)} ${b.costKind} → ${fmtCad(a.costCad)} ${a.costKind} (${why(reason, b, a)})`,
      });
    }
  }
  const newMonths = Object.keys(after)
    .filter((m) => !(m in before))
    .sort();
  return { moved, newMonths };
}
