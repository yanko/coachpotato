/** Statement periods (TS-2): calendar months, bill periods, custom ranges, and their comparisons. */

export type PeriodKind = "month" | "bill" | "custom";

export interface DateRange {
  /** Inclusive local dates, `YYYY-MM-DD`. */
  from: string;
  to: string;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const date = (s: string) => Temporal.PlainDate.from(s);

/** The calendar month before the one `today` is in, `YYYY-MM`. */
export const lastCompleteMonth = (today: string) =>
  Temporal.PlainYearMonth.from(today.slice(0, 7)).subtract({ months: 1 }).toString();

export function monthRange(ym: string): DateRange {
  const m = Temporal.PlainYearMonth.from(ym);
  return {
    from: m.toPlainDate({ day: 1 }).toString(),
    to: m.toPlainDate({ day: m.daysInMonth }).toString(),
  };
}

export const daysIn = (r: DateRange) =>
  date(r.from).until(date(r.to), { largestUnit: "days" }).days + 1;

/**
 * The period to compare with, just before: the previous month, the previous bill period (when
 * known), or a range of the same length.
 */
export function previousRange(
  kind: PeriodKind,
  r: DateRange,
  bills: readonly DateRange[] = [],
): DateRange {
  if (kind === "month")
    return monthRange(
      Temporal.PlainYearMonth.from(r.from.slice(0, 7)).subtract({ months: 1 }).toString(),
    );
  if (kind === "bill") {
    const prior = [...bills]
      .filter((b) => b.to < r.from)
      .sort((a, b) => a.from.localeCompare(b.from))
      .at(-1);
    if (prior) return prior;
  }
  const n = daysIn(r);
  const to = date(r.from).subtract({ days: 1 });
  return { from: to.subtract({ days: n - 1 }).toString(), to: to.toString() };
}

/** The same dates a year earlier (Feb 29 → Feb 28). */
export const lastYearRange = (r: DateRange): DateRange => ({
  from: date(r.from).subtract({ years: 1 }).toString(),
  to: date(r.to).subtract({ years: 1 }).toString(),
});

/** The 13 months ending with `endYm`, oldest first. */
export const monthsEnding = (endYm: string, n = 13): string[] => {
  const end = Temporal.PlainYearMonth.from(endYm);
  return Array.from({ length: n }, (_, i) => end.subtract({ months: n - 1 - i }).toString());
};

/** "Dec 2, 2026". */
export const fmtDate = (d: string) => {
  const p = date(d);
  return `${(MONTHS[p.month - 1] as string).slice(0, 3)} ${p.day}, ${p.year}`;
};

/** "Nov 1–5", "Oct 28 – Nov 5", "Dec 30, 2026 – Jan 2, 2027" or "Mar 1" (no year within one). */
export function shortRange(from: string, to: string): string {
  const a = date(from);
  const b = date(to);
  const mon = (p: Temporal.PlainDate) => (MONTHS[p.month - 1] as string).slice(0, 3);
  if (from === to) return `${mon(a)} ${a.day}`;
  if (a.year !== b.year) return `${fmtDate(from)} – ${fmtDate(to)}`;
  if (a.month === b.month) return `${mon(a)} ${a.day}–${b.day}`;
  return `${mon(a)} ${a.day} – ${mon(b)} ${b.day}`;
}

/**
 * 13-month chart labels: month initials, the year once on each side of a year boundary
 * ("N", "D '25", "J '26", "F", …). Never longer than five characters.
 */
export function monthInitials(months: readonly string[]): string[] {
  return months.map((ym, i) => {
    const m = Number(ym.slice(5, 7));
    const initial = (MONTHS[m - 1] as string).slice(0, 1);
    const yy = ym.slice(2, 4);
    const boundary =
      (m === 12 && months[i + 1]?.slice(5, 7) === "01") ||
      (m === 1 && months[i - 1]?.slice(5, 7) === "12");
    return boundary ? `${initial} '${yy}` : initial;
  });
}

/** "Nov 2026". */
export const fmtMonthShort = (ym: string) =>
  `${(MONTHS[Number(ym.slice(5, 7)) - 1] as string).slice(0, 3)} ${ym.slice(0, 4)}`;

/** "November 2026", "Bill period Nov 3 – Dec 2, 2026" or "Nov 3 – Dec 2, 2026". */
export function periodLabel(kind: PeriodKind, r: DateRange): string {
  if (kind === "month") return `${MONTHS[Number(r.from.slice(5, 7)) - 1]} ${r.from.slice(0, 4)}`;
  const a = date(r.from);
  const b = date(r.to);
  const left =
    a.year === b.year ? `${(MONTHS[a.month - 1] as string).slice(0, 3)} ${a.day}` : fmtDate(r.from);
  const range = `${left} – ${fmtDate(r.to)}`;
  return kind === "bill" ? `Bill period ${range}` : range;
}

/** True when two inclusive ranges share a day. */
export const overlaps = (a: DateRange, b: DateRange) => a.from <= b.to && b.from <= a.to;
