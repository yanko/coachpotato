/**
 * The synthetic site behind every committed fixture: a coach house (measured by an Efergy clamp)
 * and a main house, both on one shared utility meter. Deterministic (seeded PRNG); every number
 * is made up. The clamp's clock runs on fixed UTC−04:00 all year (no DST), like the real device.
 *
 * The clamp export carries the quirks the DQ engine must handle (SPEC §7, all by construction):
 * - one gap (missing rows) GAP_FIRST … GAP_LAST, then a duplicate hour whose two rows (2.35 and
 *   0.95) disagree by more than 2× (edge rule b: the kept 0.95 is excluded);
 * - a short dropout (SHORT_ZERO_HOURS rows of 0.00) whose preceding hour reads 0.07 (edge rule a)
 *   and whose following hour has two rows, 0 then a real value (the real value is kept);
 * - a long dropout of LONG_ZERO_HOURS rows of 0.00;
 * - DD and MM rollups computed like the device (Σ raw rows, duplicates included); no MM row for
 *   MM_MISSING; the last, partial HH month has no MM row either.
 */
import {
  classifyTou,
  deviceToInstant,
  holidayDateSet,
  instantToDeviceText,
  oebHolidaySeeds,
  pricingParts,
} from "../../packages/core/src/index.ts";

export const SENSOR = "000000";
export const CLAMP_CLOCK = { mode: "fixed_offset", offsetMinutes: -240 };
/** The model runs from here (MM-only months come first), the HH export covers HH_FIRST…HH_LAST. */
export const MODEL_FIRST = "2024-12-01 00:00";
export const HH_FIRST = "2025-12-15 00:00";
export const HH_LAST = "2026-12-10 11:00";
export const GAP_FIRST = "2026-03-09 12:00";
export const GAP_LAST = "2026-03-17 08:00";
export const GAP_DUP = "2026-03-17 09:00";
export const SHORT_ZERO_FIRST = "2026-04-11 21:00";
export const SHORT_ZERO_HOURS = 39;
export const LONG_ZERO_FIRST = "2026-08-20 21:00";
export const LONG_ZERO_HOURS = 300;
export const MM_MISSING = "2026-06";
export const DD_FIRST = "2026-11-10";
export const DD_DAYS = 30;
/** The shared meter's Green Button export: Toronto dates, inclusive. */
export const METER_FIRST = "2026-01-01";
export const METER_LAST = "2026-04-30";
/** Meter hours the utility estimated (an outage inside the short clamp dropout). */
export const METER_ESTIMATED = { date: "2026-04-12", fromHour: 9, hours: 6 };
/** The main house is empty for a week: the clamp's own error then shows as negative residuals. */
const AWAY = ["2026-02-14", "2026-02-21"];

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;

/**
 * A rolling-window export pair (ING-10): the device keeps about 350 days, so the next day's export
 * adds new hours at the end and drops the oldest. Day 2 = day 1 − its first 24 hours + 27 new
 * hours; DD moves one day; MM is byte-identical.
 */
export const ROLLING = {
  day1: { hhFirst: "2025-12-14 00:00", hhLast: HH_LAST, ddFirst: "2026-11-10" },
  day2: { hhFirst: "2025-12-15 00:00", hhLast: "2026-12-11 14:00", ddFirst: "2026-11-11" },
};

/** Every model hour: UTC start, clamp device text, Toronto local parts, true loads, clamp reading. */
export function siteHours(last = HH_LAST) {
  const rnd = mulberry32(20261214);
  const gauss = () => {
    const u = 1 - rnd();
    const v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const holidays = holidayDateSet(oebHolidaySeeds());
  const t0 = deviceToInstant(MODEL_FIRST, CLAMP_CLOCK).epochMilliseconds;
  const t1 = deviceToInstant(last, CLAMP_CLOCK).epochMilliseconds;
  const out = [];
  let day = "";
  let anomaly = 0;
  let ev = false;
  for (let t = t0; t <= t1; t += 3_600_000) {
    const startUtc = new Date(t).toISOString().replace(".000Z", "Z");
    const local = instantToDeviceText(startUtc, "local_with_dst");
    const p = pricingParts(local, "local_with_dst");
    if (p.date !== day) {
      day = p.date;
      anomaly = 0.7 * anomaly + 2.5 * gauss();
      ev = rnd() < 0.3;
    }
    const doy =
      (Date.parse(`${p.date}T00:00:00Z`) - Date.parse(`${p.year}-01-01T00:00:00Z`)) / 864e5;
    const temp =
      6 -
      16 * Math.cos((2 * Math.PI * (doy - 18)) / 365.25) +
      anomaly +
      4 * Math.sin((2 * Math.PI * (p.hour - 9)) / 24);
    const weekend = p.dayOfWeek >= 6 || holidays.has(p.date);
    const h = p.hour;

    let coach = 0.3 + 0.02 * gauss();
    coach += Math.max(0, 15 - temp) * 0.05 + Math.max(0, temp - 23) * 0.06;
    if (h >= 6 && h < 9) coach += 0.3;
    if (h >= 17 && h < 22) coach += 0.55;
    if (h >= 22) coach += 0.2;
    if (weekend && h >= 9 && h < 17) coach += 0.25;
    if (rnd() < 0.06) coach += 0.6 + 1.6 * rnd();
    coach = r3(Math.max(0.05, coach));

    let main;
    if (p.date >= AWAY[0] && p.date <= AWAY[1]) {
      main = 0.03 + 0.05 * rnd();
    } else {
      main = 0.45 + 0.03 * gauss();
      main += Math.max(0, 15 - temp) * 0.025 + Math.max(0, temp - 21) * 0.2;
      if (h >= 6 && h < 9) main += 0.5;
      if (h >= 17 && h < 23) main += 0.9;
      if (weekend && h >= 9 && h < 17) main += 0.4;
      if (ev && !weekend && (h >= 23 || h < 3)) main += 5.8;
      if (rnd() < 0.08) main += 0.5 + 2 * rnd();
    }
    main = r3(Math.max(0.02, main));

    const clamp = r2(Math.max(0, coach * 1.02 + 0.03 * gauss()));
    out.push({
      startUtc,
      device: instantToDeviceText(startUtc, CLAMP_CLOCK),
      local,
      parts: p,
      coach,
      main,
      meterKwh: r3(coach + main),
      clamp,
      tou: classifyTou(p, holidays),
    });
  }
  return out;
}

/** The clamp's HH rows ([device text, kWh]) with every quirk applied, in export order. */
export function clampRows(hours, hhFirst = HH_FIRST) {
  const rows = [];
  const zeroRun = (first, n) => {
    const start = hours.findIndex((x) => x.device === first);
    return new Set(hours.slice(start, start + n).map((x) => x.device));
  };
  const shortZeros = zeroRun(SHORT_ZERO_FIRST, SHORT_ZERO_HOURS);
  const longZeros = zeroRun(LONG_ZERO_FIRST, LONG_ZERO_HOURS);
  const shortIdx = hours.findIndex((x) => x.device === SHORT_ZERO_FIRST);
  const beforeShort = hours[shortIdx - 1]?.device;
  const afterShort = hours[shortIdx + SHORT_ZERO_HOURS]?.device;
  for (const h of hours) {
    if (h.device < hhFirst) continue;
    if (h.device >= GAP_FIRST && h.device <= GAP_LAST) continue;
    if (h.device === GAP_DUP) {
      rows.push([h.device, 2.35], [h.device, 0.95]);
    } else if (shortZeros.has(h.device) || longZeros.has(h.device)) {
      rows.push([h.device, 0]);
    } else if (h.device === beforeShort) {
      rows.push([h.device, 0.07]);
    } else if (h.device === afterShort) {
      rows.push([h.device, 0], [h.device, h.clamp]);
    } else {
      rows.push([h.device, h.clamp]);
    }
  }
  return rows;
}

const header = `Timestamp, Energy_${SENSOR}_kWh`;
const csv = (lines) => `${[header, ...lines].join("\r\n")}\r\n`;

/** Efergy HH.CSV / DD.CSV / MM.CSV text: CRLF, padded values, a NUL inside DD's quoted dates. */
export function efergyFiles(hours, window = { hhFirst: HH_FIRST, ddFirst: DD_FIRST }) {
  const { hhFirst, ddFirst } = window;
  const rows = clampRows(hours, hhFirst);
  const hh = csv(rows.map(([t, v]) => `"${t}",${v.toFixed(2).padStart(7)}`));

  const byDay = new Map();
  for (const [t, v] of rows) byDay.set(t.slice(0, 10), (byDay.get(t.slice(0, 10)) ?? 0) + v);
  const days = [...byDay.keys()].filter((d) => d >= ddFirst).slice(0, DD_DAYS);
  const dd = csv(days.map((d) => `"${d}\u0000",${byDay.get(d).toFixed(2).padStart(8)}`));

  // MM: the model's clamp readings before the HH export, the exported rows inside it.
  const byMonth = new Map();
  for (const h of hours)
    if (h.device < hhFirst)
      byMonth.set(h.device.slice(0, 7), (byMonth.get(h.device.slice(0, 7)) ?? 0) + h.clamp);
  for (const [t, v] of rows) byMonth.set(t.slice(0, 7), (byMonth.get(t.slice(0, 7)) ?? 0) + v);
  const lastMonth = (rows.at(-1)?.[0] ?? HH_LAST).slice(0, 7);
  const months = [...byMonth.keys()].filter((m) => m !== MM_MISSING && m !== lastMonth);
  const mm = csv(months.map((m) => `"${m}",${byMonth.get(m).toFixed(2).padStart(9)}`));
  return { hh, dd, mm, rows };
}

export const TOU_CODE = { on: 1, mid: 2, off: 3 };
