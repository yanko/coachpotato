import { describe, expect, it } from "vitest";
import {
  analyzeHourly,
  bandsOf,
  currentPriceDate,
  dailySeries,
  fillHours,
  type HourRecord,
  holidayDateSet,
  hourDayMatrix,
  hourlySeries,
  issueGroups,
  oebHolidaySeeds,
  overview,
  parseEfergyCsv,
  planComparison,
  type StoredHour,
} from "../src/index.ts";
import { fixture, round2 } from "./helpers.ts";

const dq = analyzeHourly(parseEfergyCsv(fixture("HH.CSV")).rows);
/** What the API stores in `readings` (gaps are absent rows). */
const stored: StoredHour[] = dq.hours
  .filter((h) => h.kwh !== null)
  .map((h) => ({
    deviceText: h.deviceText,
    kwh: h.kwh as number,
    cls: h.cls,
    included: h.included,
    note: h.note ?? null,
  }));
const hours = fillHours(stored);
const holidays = holidayDateSet(oebHolidaySeeds());

const rec = (
  deviceText: string,
  kwh: number | null,
  cls: HourRecord["cls"] = "ok",
  included = cls === "ok",
): HourRecord => ({
  deviceText,
  kwh,
  raw: kwh === null ? [] : [kwh],
  cls,
  included,
  duplicate: false,
});

describe("fillHours", () => {
  it("rebuilds the continuous series from stored readings, gaps included", () => {
    expect(hours).toHaveLength(8652);
    expect(hours.filter((h) => h.cls === "gap")).toHaveLength(189);
    expect(fillHours([])).toEqual([]);
  });

  it("keeps the goldens through the stored round trip", () => {
    const pc = planComparison(hours, {
      clockMode: "device_standard_time",
      holidays,
      pricesAsOf: "2026-11-01",
    });
    expect(round2(pc.all.kwh)).toBe(9535.56);
    expect(round2(pc.all.tou / 100)).toBe(1091.65);
    expect(round2(pc.all.ulo / 100)).toBe(1269.59);
    expect(round2(pc.all.tiered / 100)).toBe(1091.4);
    expect(round2(pc.tieredUnscaled / 100)).toBe(1084.9);
  });
});

describe("hourly series and bands", () => {
  it("gaps and dropouts are null, never 0, and shaded", () => {
    const s = hourlySeries(hours, { from: "2026-03-09 00:00", to: "2026-03-18 00:00" });
    expect(s.points[0]?.t).toBe("2026-03-09 00:00");
    expect(s.points.find((p) => p.t === "2026-03-10 00:00")).toMatchObject({
      kwh: null,
      cls: "gap",
    });
    expect(s.bands).toContainEqual({
      kind: "gap",
      start: "2026-03-09 12:00",
      end: "2026-03-17 08:00",
      hours: 189,
    });
    // the 0.95 edge is excluded but still has a value
    expect(s.points.find((p) => p.t === "2026-03-17 09:00")).toMatchObject({
      kwh: 0.95,
      included: false,
    });
    expect(s.bands).toContainEqual({
      kind: "excluded",
      start: "2026-03-17 09:00",
      end: "2026-03-17 09:00",
      hours: 1,
    });
  });

  it("dropout runs become dropout bands", () => {
    const b = bandsOf(hourlySeries(hours).points.map((p) => rec(p.t, p.kwh, p.cls, p.included)));
    const drop = b.filter((x) => x.kind === "dropout");
    expect(drop.reduce((s, x) => s + x.hours, 0)).toBe(339);
  });
});

describe("daily series", () => {
  const days = dailySeries(hours);
  it("one row per device date with coverage", () => {
    expect(days).toHaveLength(361);
    expect(days[0]).toMatchObject({ date: "2025-12-15", includedHours: 24, coverage: 1 });
    expect(days.at(-1)).toMatchObject({
      date: "2026-12-10",
      expectedHours: 12,
      includedHours: 12,
      coverage: 0.5,
    });
  });

  it("a day with no measured hour is null, a measured zero stays 0", () => {
    const d = days.find((x) => x.date === "2026-03-12");
    expect(d).toMatchObject({ kwh: null, gapHours: 24, coverage: 0 });
    const synthetic = dailySeries([
      rec("2026-01-01 00:00", 0),
      rec("2026-01-02 00:00", null, "gap"),
    ]);
    expect(synthetic.map((x) => x.kwh)).toEqual([0, null]);
    expect(round2(days.reduce((s, x) => s + (x.kwh ?? 0), 0))).toBe(9535.56);
  });

  it("7-day mean skips days without data", () => {
    const s = dailySeries([
      rec("2026-01-01 00:00", 2),
      rec("2026-01-02 00:00", null, "gap"),
      rec("2026-01-03 00:00", 4),
    ]);
    expect(s.map((x) => x.avg7)).toEqual([2, 2, 3]);
    expect(dailySeries([rec("2026-01-01 00:00", null, "gap")])[0]?.avg7).toBeNull();
  });
});

describe("hour × day matrix", () => {
  it("has a cell per hour and null for unusable hours", () => {
    const m = hourDayMatrix(hours);
    expect(m.dates).toHaveLength(361);
    expect(m.cells).toHaveLength(8652);
    expect(m.cells.find(([d, h]) => m.dates[d] === "2026-03-12" && h === 5)?.[2]).toBeNull();
  });
});

describe("overview and issue groups", () => {
  it("health = coverage of the last 12 months with the problem groups", () => {
    const o = overview(hours, dq.issues);
    expect(o.range).toEqual({ first: "2025-12-15 00:00", last: "2026-12-10 11:00" });
    expect(round2((o.totals?.coverage ?? 0) * 100)).toBe(93.87);
    // Less than 12 months of data: the window starts at the first hour, still 8,760 h long.
    expect(o.last12?.from).toBe("2025-12-15 00:00");
    expect(o.last12?.expectedHours).toBe(8760);
    expect(o.health).toEqual({
      score: 92.7,
      grade: "fair",
      problemGroups: ["gap", "dropout", "duplicate"],
    });
    expect(o.peakHour?.kwh).toBeGreaterThan(4);
    expect(o.baseloadW).toBeGreaterThan(0);
    expect(o.baseloadWindow).toEqual({ from: "2026-11-10 12:00", to: "2026-12-10 11:00" });
    // Peak is taken from the same 12-month window as the other dashboard figures.
    expect((o.peakHour?.t ?? "") >= (o.last12?.from ?? "~")).toBe(true);
    expect(o.last12?.avgDailyKwh).toBeCloseTo((9535.56 / 8122) * 24, 0);
  });

  it("empty data", () => {
    expect(overview([], [])).toMatchObject({ range: null, health: null });
  });

  it("grades", () => {
    // one full day of data scores 24 / 8760 of the 12-month window
    const realHours = fillHours(
      Array.from({ length: 24 }, (_, h) => ({
        deviceText: `2026-01-01 ${String(h).padStart(2, "0")}:00`,
        kwh: 1,
        cls: "ok" as const,
        included: true,
      })),
    );
    expect(overview(realHours, []).health?.grade).toBe("poor");
  });

  it("groups issues by kind", () => {
    const g = issueGroups(dq.issues);
    // SPEC §4.2: issues = missing/ambiguous data; flags = present but suspicious.
    expect(g.filter((x) => x.class === "issue").map((x) => x.kind)).toEqual([
      "dropout",
      "duplicate",
      "gap",
    ]);
    expect(g.filter((x) => x.class === "flag").map((x) => x.kind)).toEqual(["suspect_edge"]);
    expect(g.map((x) => x.kind)).toEqual(["dropout", "duplicate", "gap", "suspect_edge"]);
    expect(g.find((x) => x.kind === "suspect_edge")).toMatchObject({ count: 6, excludedCount: 2 });
    expect(g.find((x) => x.kind === "gap")).toMatchObject({ count: 1, hours: 189 });
    expect(g.find((x) => x.kind === "dropout")).toMatchObject({ count: 2, hours: 339 });
  });
});

describe("plan comparison", () => {
  const pc = planComparison(hours, {
    clockMode: "device_standard_time",
    holidays,
    pricesAsOf: "2026-11-01",
  });

  it("labels months under 90 % coverage and keeps them out of the winner", () => {
    const aug = pc.months.find((m) => m.month === "2026-08");
    expect(aug?.incomplete).toBe(true);
    expect(round2((aug?.coverage ?? 0) * 100)).toBeCloseTo(64.1, 0);
    expect(pc.months.find((m) => m.month === "2026-01")?.incomplete).toBe(false);
    const incomplete = pc.months.filter((m) => m.incomplete).map((m) => m.month);
    expect(incomplete).toEqual(["2025-12", "2026-03", "2026-08", "2026-12"]);
    expect(pc.complete.months).toBe(pc.months.length - incomplete.length);
    expect(pc.cheapest).toBe("tou");
    expect(round2(pc.months.reduce((s, m) => s + m.tou, 0))).toBe(round2(pc.all.tou));
  });

  it("TOU split and per-month TOU kWh add up", () => {
    expect(pc.touSplit.off * 100).toBeCloseTo(69.5, 1);
    const jan = pc.months.find((m) => m.month === "2026-01");
    expect(round2((jan?.touKwh.off ?? 0) + (jan?.touKwh.mid ?? 0) + (jan?.touKwh.on ?? 0))).toBe(
      round2(jan?.kwh ?? 0),
    );
  });

  it("no winner when a plan is unpriced", () => {
    const hist = planComparison(hours, { clockMode: "device_standard_time", holidays });
    const anyUnpriced = Object.values(hist.unpricedKwh).some((v) => v > 0);
    if (anyUnpriced) expect(hist.cheapest).toBeNull();
    expect(hist.pricesAsOf).toBeNull();
  });

  it("current price date is the newest TOU row in effect", () => {
    expect(currentPriceDate("2026-12-14")).toBe("2026-11-01");
    expect(currentPriceDate("1990-01-01")).toBeNull();
  });
});
