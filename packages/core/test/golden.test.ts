/**
 * SPEC §7 cost goldens on the synthetic clamp export: 2026-11-01 prices for the whole year, energy only, OEB holidays,
 * gaps/dropouts/excluded edges left out, Tiered thresholds scaled by coverage. ±$0.02.
 */
import { describe, expect, it } from "vitest";
import {
  analyzeHourly,
  type ClockMode,
  energyCost,
  holidayDateSet,
  oebHolidaySeeds,
  parseEfergyCsv,
  touSplit,
} from "../src/index.ts";
import { fixture } from "./helpers.ts";

const hh = parseEfergyCsv(fixture("HH.CSV")).rows;
const holidays = holidayDateSet(oebHolidaySeeds());

interface Golden {
  basis: "measured" | "cleaned";
  clockMode: ClockMode;
  kwh: number;
  tou: number;
  ulo: number;
  tiered: number;
  tieredUnscaled: number;
  split: [number, number, number];
}

const GOLDENS: Golden[] = [
  {
    basis: "measured",
    clockMode: "device_standard_time",
    kwh: 9535.56,
    tou: 1091.65,
    ulo: 1269.59,
    tiered: 1091.4,
    tieredUnscaled: 1084.9,
    split: [69.5, 14.9, 15.6],
  },
  {
    basis: "measured",
    clockMode: "local_with_dst",
    kwh: 9535.56,
    tou: 1094.01,
    ulo: 1289.02,
    tiered: 1091.37,
    tieredUnscaled: 1084.86,
    split: [69.1, 15.2, 15.7],
  },
  {
    basis: "cleaned",
    clockMode: "device_standard_time",
    kwh: 9536.58,
    tou: 1091.83,
    ulo: 1269.73,
    tiered: 1091.51,
    tieredUnscaled: 1085.02,
    split: [69.5, 14.9, 15.6],
  },
  {
    basis: "cleaned",
    clockMode: "local_with_dst",
    kwh: 9536.58,
    tou: 1094.2,
    ulo: 1289.16,
    tiered: 1091.48,
    tieredUnscaled: 1084.97,
    split: [69.1, 15.2, 15.7],
  },
];

const TOL = 0.02;

describe("SPEC §7 cost goldens", () => {
  for (const g of GOLDENS) {
    it(`${g.basis}, ${g.clockMode}`, () => {
      const dq = analyzeHourly(hh, { clockMode: g.clockMode });
      const r = energyCost(dq.hours, {
        clockMode: g.clockMode,
        holidays,
        pricesAsOf: "2026-11-01",
        basis: g.basis,
      });
      expect(r.kwh).toBeCloseTo(g.kwh, 2);
      expect(Math.abs(r.tou.cents / 100 - g.tou)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(r.ulo.cents / 100 - g.ulo)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(r.tiered.scaledCents / 100 - g.tiered)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(r.tiered.unscaledCents / 100 - g.tieredUnscaled)).toBeLessThanOrEqual(TOL);
      const s = touSplit(r);
      expect([s.off, s.mid, s.on].map((x) => Math.round(x * 1000) / 10)).toEqual(g.split);
      expect(r.tou.unpricedKwh + r.ulo.unpricedKwh + r.tiered.unpricedKwh).toBe(0);
    });
  }

  it("measured, fixed UTC−04:00 (the synthetic clamp's own clock)", () => {
    const dq = analyzeHourly(hh);
    const r = energyCost(dq.hours, {
      clockMode: { mode: "fixed_offset", offsetMinutes: -240 },
      holidays,
      pricesAsOf: "2026-11-01",
    });
    expect(r.kwh).toBeCloseTo(9535.56, 2);
    expect(Math.abs(r.tou.cents / 100 - 1094.56)).toBeLessThanOrEqual(TOL);
    expect(Math.abs(r.ulo.cents / 100 - 1298.95)).toBeLessThanOrEqual(TOL);
    expect(Math.abs(r.tiered.scaledCents / 100 - 1091.35)).toBeLessThanOrEqual(TOL);
    const s = touSplit(r);
    expect([s.off, s.mid, s.on].map((x) => Math.round(x * 1000) / 10)).toEqual([69.1, 15.1, 15.8]);
  });

  it("Tiered scale factors (measured, unshifted)", () => {
    const dq = analyzeHourly(hh, { clockMode: "local_with_dst" });
    const r = energyCost(dq.hours, {
      clockMode: "local_with_dst",
      holidays,
      pricesAsOf: "2026-11-01",
    });
    const f = Object.fromEntries(
      r.tiered.months.map((m) => [m.month, Math.round(m.factor * 1000) / 1000]),
    );
    expect(f).toEqual({
      "2025-12": 0.548,
      "2026-01": 1,
      "2026-02": 1,
      "2026-03": 0.745,
      "2026-04": 0.944,
      "2026-05": 1,
      "2026-06": 1,
      "2026-07": 1,
      "2026-08": 0.641,
      "2026-09": 0.954,
      "2026-10": 1,
      "2026-11": 1,
      "2026-12": 0.306,
    });
  });

  it("shifted months use real local hours (March 743, November 721)", () => {
    const dq = analyzeHourly(hh);
    const r = energyCost(dq.hours, {
      clockMode: "device_standard_time",
      holidays,
      pricesAsOf: "2026-11-01",
    });
    const h = Object.fromEntries(r.tiered.months.map((m) => [m.month, m.hoursInMonth]));
    expect(h["2026-03"]).toBe(743);
    expect(h["2026-11"]).toBe(721);
  });

  it("Dec 1–10 2026 at current TOU with weekends off-peak = $45.33", () => {
    const dq = analyzeHourly(hh);
    const r = energyCost(dq.hours, {
      clockMode: "device_standard_time",
      holidays,
      pricesAsOf: "2026-11-01",
      from: "2026-12-01 00:00",
      to: "2026-12-10 23:00",
    });
    expect(r.hours).toBe(228);
    expect(Math.round(r.tou.cents) / 100).toBe(45.33);
  });

  it("the old spreadsheet's method gives $40.65 (regression of its bugs, not app behaviour)", () => {
    // Bugs reproduced on purpose: 2024 prices, Jun–Sep summer, weekday column ignored.
    const grid = (month: number, hour: number) => {
      const summer = month > 5 && month < 10;
      const onWinter = (hour >= 7 && hour < 11) || (hour >= 17 && hour < 19);
      const mid = hour >= 11 && hour < 17;
      if (hour < 7 || hour >= 19) return 7.6;
      return summer ? (mid ? 15.8 : 12.2) : onWinter ? 15.8 : mid ? 12.2 : 7.6;
    };
    const dec = hh.filter((r) => r.deviceText >= "2026-12-01");
    const cents = dec.reduce(
      (t, r) =>
        t + r.kwh * grid(Number(r.deviceText.slice(5, 7)), Number(r.deviceText.slice(11, 13))),
      0,
    );
    expect(Math.round(cents) / 100).toBe(40.65);
  });
});
