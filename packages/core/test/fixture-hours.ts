import {
  analyzeHourly,
  fillHours,
  holidayDateSet,
  oebHolidaySeeds,
  parseEfergyCsv,
  type StoredHour,
} from "../src/index.ts";
import { fixture } from "./helpers.ts";

/** HH.CSV through the DQ engine, stored and reloaded as the API does (gaps are absent rows). */
export const dq = analyzeHourly(parseEfergyCsv(fixture("HH.CSV")).rows);
export const stored: StoredHour[] = dq.hours
  .filter((h) => h.kwh !== null)
  .map((h) => ({
    deviceText: h.deviceText,
    kwh: h.kwh as number,
    cls: h.cls,
    included: h.included,
    note: h.note ?? null,
  }));
export const hours = fillHours(stored);
export const holidays = holidayDateSet(oebHolidaySeeds());
export const GOLDEN_OPTS = {
  clockMode: "device_standard_time" as const,
  holidays,
  pricesAsOf: "2026-11-01",
};
