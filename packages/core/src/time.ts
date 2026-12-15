/**
 * Device time handling. The Efergy clock writes naive local timestamps and ignores DST
 * (CONTEXT §6). All period logic goes through Temporal with the IANA zone; no hand-rolled
 * DST math.
 */

export const ONTARIO_TZ = "America/Toronto";
/** Offset assumed for the device clock in `device_standard_time` mode (EST). */
export const DEVICE_STANDARD_OFFSET = "-05:00";

export const CLOCK_MODES = ["device_standard_time", "local_with_dst", "fixed_offset"] as const;
/**
 * How the device clock relates to real time:
 * - `device_standard_time`: fixed EST (UTC−05:00) all year;
 * - `local_with_dst`: Toronto wall time, following DST;
 * - `fixed_offset`: a fixed UTC offset all year (e.g. UTC−04:00 for a clock left on EDT).
 */
export type ClockMode = (typeof CLOCK_MODES)[number];

/** A clock mode plus, for `fixed_offset`, its offset in minutes east of UTC (−240 = UTC−04:00). */
export interface Clock {
  mode: ClockMode;
  offsetMinutes?: number | null;
}
/** Either a bare mode (no offset needed) or a full clock. */
export type ClockArg = ClockMode | Clock;

export const clockModeOf = (c: ClockArg): ClockMode => (typeof c === "string" ? c : c.mode);

/** "−04:00" style offset text for minutes east of UTC. */
export function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const a = Math.abs(minutes);
  return `${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** The clock's fixed UTC offset, or null when it follows Toronto DST. */
export function clockOffset(c: ClockArg): string | null {
  const mode = clockModeOf(c);
  if (mode === "local_with_dst") return null;
  if (mode === "device_standard_time") return DEVICE_STANDARD_OFFSET;
  const m = typeof c === "string" ? null : c.offsetMinutes;
  if (m === null || m === undefined || !Number.isInteger(m))
    throw new RangeError("Clock mode fixed_offset needs a whole number of offset minutes");
  return formatOffset(m);
}

/** Clock of a sensor's settings. */
export const clockOf = (s: {
  clockMode: ClockMode;
  clockOffsetMinutes?: number | null;
}): Clock => ({
  mode: s.clockMode,
  offsetMinutes: s.clockOffsetMinutes ?? null,
});

/** Human label, e.g. "UTC−04:00 all year". */
export function clockLabel(c: ClockArg): string {
  const off = clockOffset(c);
  return off === null ? "Toronto local time (follows DST)" : `UTC${off.replace("-", "−")} all year`;
}

/** Wall-clock fields used for tariff bucketing. */
export interface LocalParts {
  /** YYYY-MM-DD */
  date: string;
  /** YYYY-MM */
  yearMonth: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  /** ISO day of week: 1 = Monday … 7 = Sunday */
  dayOfWeek: number;
}

export type DstStatus = "normal" | "nonexistent" | "ambiguous";

const HOUR_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;

/** Parse an hourly device timestamp (`YYYY-MM-DD HH:MM`) as a naive date-time. */
export function parseDeviceHour(text: string): Temporal.PlainDateTime {
  const m = HOUR_RE.exec(text);
  if (!m) throw new RangeError(`Not an hourly device timestamp: ${JSON.stringify(text)}`);
  const [, y, mo, d, h, mi] = m;
  return Temporal.PlainDateTime.from(
    {
      year: Number(y),
      month: Number(mo),
      day: Number(d),
      hour: Number(h),
      minute: Number(mi),
    },
    { overflow: "reject" },
  );
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** Format a naive date-time back to the device's hourly text form. */
export function formatDeviceHour(p: Temporal.PlainDateTime): string {
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** Naive hour arithmetic in device space (the device clock has no DST). */
export function addDeviceHours(text: string, hours: number): string {
  return formatDeviceHour(parseDeviceHour(text).add({ hours }));
}

/** Number of naive hours from `a` to `b` (b − a). */
export function deviceHoursBetween(a: string, b: string): number {
  return parseDeviceHour(a).until(parseDeviceHour(b), { largestUnit: "hours" }).hours;
}

function partsOf(p: Temporal.PlainDateTime | Temporal.ZonedDateTime): LocalParts {
  return {
    date: `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`,
    yearMonth: `${pad(p.year, 4)}-${pad(p.month)}`,
    year: p.year,
    month: p.month,
    day: p.day,
    hour: p.hour,
    dayOfWeek: p.dayOfWeek,
  };
}

/** How a naive wall time maps into America/Toronto. */
export function dstStatus(p: Temporal.PlainDateTime, tz: string = ONTARIO_TZ): DstStatus {
  const earlier = p.toZonedDateTime(tz, { disambiguation: "earlier" });
  const later = p.toZonedDateTime(tz, { disambiguation: "later" });
  if (earlier.equals(later)) return "normal";
  const keepsWallTime = earlier.toPlainDateTime().equals(p) && later.toPlainDateTime().equals(p);
  return keepsWallTime ? "ambiguous" : "nonexistent";
}

/** UTC instant of a device hour under the given clock mode. */
export function deviceToInstant(text: string, clock: ClockArg): Temporal.Instant {
  const p = parseDeviceHour(text);
  const off = clockOffset(clock);
  if (off !== null) return p.toZonedDateTime(off).toInstant();
  return p.toZonedDateTime(ONTARIO_TZ, { disambiguation: "compatible" }).toInstant();
}

/** Device text of a UTC instant under a fixed-offset clock (inverse of deviceToInstant). */
export function instantToDeviceText(instant: Temporal.Instant | string, clock: ClockArg): string {
  const i = typeof instant === "string" ? Temporal.Instant.from(instant) : instant;
  const off = clockOffset(clock);
  const z = i.toZonedDateTimeISO(off ?? ONTARIO_TZ);
  return formatDeviceHour(z.toPlainDateTime());
}

/**
 * Wall-clock fields used for TOU bucketing.
 * - fixed-offset clocks (`device_standard_time`, `fixed_offset`): convert to real Toronto time.
 * - `local_with_dst`: the device wall clock is taken as the local frame as-is.
 */
export function pricingParts(text: string, clock: ClockArg): LocalParts {
  const p = parseDeviceHour(text);
  if (clockModeOf(clock) === "local_with_dst") return partsOf(p);
  return partsOf(deviceToInstant(text, clock).toZonedDateTimeISO(ONTARIO_TZ));
}

/** Days in a calendar month (YYYY-MM). */
export function daysInMonth(yearMonth: string): number {
  return Temporal.PlainYearMonth.from(yearMonth).daysInMonth;
}

/**
 * Hours in a calendar month in the pricing frame of the clock mode: real Toronto hours
 * (743 in March, 721 in November) for fixed-offset clocks, days × 24 for `local_with_dst`.
 */
export function hoursInLocalMonth(yearMonth: string, clock: ClockArg): number {
  const ym = Temporal.PlainYearMonth.from(yearMonth);
  if (clockModeOf(clock) === "local_with_dst") return ym.daysInMonth * 24;
  const start = ym.toPlainDate({ day: 1 }).toZonedDateTime({ timeZone: ONTARIO_TZ });
  const end = ym
    .add({ months: 1 })
    .toPlainDate({ day: 1 })
    .toZonedDateTime({ timeZone: ONTARIO_TZ });
  return start.until(end, { largestUnit: "hours" }).hours;
}

export interface DstTransition {
  kind: "spring_forward" | "fall_back";
  /** Local date of the transition. */
  date: string;
  /** Wall hour that is skipped (spring) or repeated (fall). */
  hour: number;
}

/** DST transitions in America/Toronto with a local date in [fromDate, toDate]. */
export function dstTransitions(fromDate: string, toDate: string): DstTransition[] {
  const out: DstTransition[] = [];
  let z: Temporal.ZonedDateTime | null = Temporal.PlainDate.from(fromDate)
    .subtract({ days: 1 })
    .toZonedDateTime({ timeZone: ONTARIO_TZ });
  const last = Temporal.PlainDate.from(toDate);
  for (;;) {
    z = z.getTimeZoneTransition("next");
    if (!z || Temporal.PlainDate.compare(z.toPlainDate(), last) > 0) break;
    const before = z.subtract({ nanoseconds: 1 });
    const forward = z.offsetNanoseconds > before.offsetNanoseconds;
    const date = z.toPlainDate().toString();
    if (Temporal.PlainDate.compare(z.toPlainDate(), Temporal.PlainDate.from(fromDate)) < 0)
      continue;
    // Spring: wall clock jumps from before.hour+1 (02:00) to z.hour (03:00); 02:00 is skipped.
    // Fall: wall clock repeats z.hour (01:00).
    out.push(
      forward
        ? { kind: "spring_forward", date, hour: z.hour - 1 }
        : { kind: "fall_back", date, hour: z.hour },
    );
  }
  return out;
}
