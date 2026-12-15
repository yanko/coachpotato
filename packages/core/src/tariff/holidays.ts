/**
 * OEB TOU/ULO holidays (BUILD-PROMPT §5.3). Off-peak all day.
 * Weekend rule (OEB, https://oeb.ca/node/672, checked 2026-12-14): if a holiday falls on a
 * weekend, the next weekday that is not also a holiday gets holiday prices.
 */

export const OEB_HOLIDAY_NAMES = [
  "New Year's Day",
  "Family Day",
  "Good Friday",
  "Victoria Day",
  "Canada Day",
  "Civic Holiday",
  "Labour Day",
  "Thanksgiving",
  "Christmas Day",
  "Boxing Day",
] as const;
export type OebHolidayName = (typeof OEB_HOLIDAY_NAMES)[number];

export interface Holiday {
  name: OebHolidayName;
  /** Calendar date of the holiday. */
  date: string;
  /** Date on which holiday pricing applies (differs when the holiday falls on a weekend). */
  observed: string;
}

const isWeekend = (d: Temporal.PlainDate) => d.dayOfWeek >= 6;

/** nth (1-based) given ISO weekday of a month. */
function nthWeekday(year: number, month: number, weekday: number, n: number): Temporal.PlainDate {
  const first = Temporal.PlainDate.from({ year, month, day: 1 });
  const offset = (weekday - first.dayOfWeek + 7) % 7;
  return first.add({ days: offset + (n - 1) * 7 });
}

/** Easter Sunday (Gregorian; anonymous / Meeus algorithm). */
export function easterSunday(year: number): Temporal.PlainDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return Temporal.PlainDate.from({ year, month, day });
}

function calendarDates(year: number): [OebHolidayName, Temporal.PlainDate][] {
  const may25 = Temporal.PlainDate.from({ year, month: 5, day: 25 });
  // Victoria Day: the last Monday before May 25
  const victoria = may25.subtract({ days: (may25.dayOfWeek - 1 + 7) % 7 || 7 });
  return [
    ["New Year's Day", Temporal.PlainDate.from({ year, month: 1, day: 1 })],
    ["Family Day", nthWeekday(year, 2, 1, 3)],
    ["Good Friday", easterSunday(year).subtract({ days: 2 })],
    ["Victoria Day", victoria],
    ["Canada Day", Temporal.PlainDate.from({ year, month: 7, day: 1 })],
    ["Civic Holiday", nthWeekday(year, 8, 1, 1)],
    ["Labour Day", nthWeekday(year, 9, 1, 1)],
    ["Thanksgiving", nthWeekday(year, 10, 1, 2)],
    ["Christmas Day", Temporal.PlainDate.from({ year, month: 12, day: 25 })],
    ["Boxing Day", Temporal.PlainDate.from({ year, month: 12, day: 26 })],
  ];
}

/** OEB holidays for one year, with weekend observance applied. */
export function oebHolidays(year: number): Holiday[] {
  const days = calendarDates(year);
  const taken = new Set(days.filter(([, d]) => !isWeekend(d)).map(([, d]) => d.toString()));
  return days.map(([name, date]) => {
    let observed = date;
    if (isWeekend(date)) {
      do observed = observed.add({ days: 1 });
      while (isWeekend(observed) || taken.has(observed.toString()));
      taken.add(observed.toString());
    }
    return { name, date: date.toString(), observed: observed.toString() };
  });
}

/** Seed list for an inclusive year range (default 2024–2028). */
export function oebHolidaySeeds(fromYear = 2024, toYear = 2028): Holiday[] {
  const out: Holiday[] = [];
  for (let y = fromYear; y <= toYear; y++) out.push(...oebHolidays(y));
  return out;
}

/** Observed dates, for period classification. */
export function holidayDateSet(holidays: readonly Holiday[]): Set<string> {
  return new Set(holidays.map((h) => h.observed));
}
