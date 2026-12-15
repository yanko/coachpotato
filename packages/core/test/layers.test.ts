import { describe, expect, it } from "vitest";
import {
  applyLayer,
  applyOverrides,
  type HourRecord,
  layerChanges,
  type Override,
  overrideProblem,
  planComparison,
} from "../src/index.ts";
import { GOLDEN_OPTS, hours } from "./fixture-hours.ts";
import { round2 } from "./helpers.ts";

const rec = (
  deviceText: string,
  kwh: number | null,
  cls: HourRecord["cls"] = "ok",
): HourRecord => ({
  deviceText,
  kwh,
  raw: kwh === null ? [] : [kwh],
  cls,
  included: cls === "ok",
  duplicate: false,
});

// 10:00 ok 1.0 · 11:00 dropout 0 · 12:00 gap · 13:00 ok 2.0 · 14:00 suspect edge (excluded) 0.05
const small: HourRecord[] = [
  rec("2026-01-05 10:00", 1),
  rec("2026-01-05 11:00", 0, "dropout"),
  rec("2026-01-05 12:00", null, "gap"),
  rec("2026-01-05 13:00", 2),
  { ...rec("2026-01-05 14:00", 0.05, "suspect_edge"), included: false },
];
const all = { from: "2026-01-05 10:00", to: "2026-01-05 14:00" };
const ov = (id: number, op: Override["op"], value: number | null, r = all): Override => ({
  id,
  op,
  value,
  ...r,
});
const total = (hs: HourRecord[]) =>
  round2(hs.reduce((s, r) => s + (r.included && r.kwh !== null ? r.kwh : 0), 0));

describe("layers", () => {
  it("raw counts every imported value, dropout zeros included; gaps stay missing", () => {
    const raw = applyLayer(small, "raw");
    expect(raw.map((r) => r.included)).toEqual([true, true, false, true, true]);
    expect(raw[1]?.orig).toBe("dropout");
    expect(total(raw)).toBe(3.05);
  });

  it("cleaned is the stored layer; adjusted and calibrated equal it without overrides", () => {
    expect(applyLayer(small, "cleaned")).toEqual(small);
    expect(applyLayer(small, "adjusted")).toEqual(small);
    expect(applyLayer(small, "calibrated")).toEqual(small);
  });

  it("calibrated multiplies every value by the factor", () => {
    const c = applyLayer(small, "calibrated", { calibrationFactor: 1.1 });
    expect(total(c)).toBe(3.3);
  });

  it("keeps the goldens on the default (calibrated, factor 1) layer of the synthetic data", () => {
    const pc = planComparison(applyLayer(hours, "calibrated"), GOLDEN_OPTS);
    expect(round2(pc.all.kwh)).toBe(9535.56);
    expect(round2(pc.all.tou / 100)).toBe(1091.65);
  });
});

describe("overrides", () => {
  it("set fills every hour in the range, gaps and dropouts included", () => {
    const { hours: h, effects } = applyOverrides(small, [ov(1, "set", 0.5)]);
    expect(h.every((r) => r.kwh === 0.5 && r.included && r.adj === "set")).toBe(true);
    expect(h[2]?.orig).toBe("gap");
    expect(effects[0]).toMatchObject({ hours: 5, kwhBefore: 3, kwhAfter: 2.5, warning: null });
  });

  it("scale changes only hours with a usable value", () => {
    const { hours: h, effects } = applyOverrides(small, [ov(1, "scale", 150)]);
    expect(h.map((r) => (r.kwh === null ? null : round2(r.kwh * 1000) / 1000))).toEqual([
      1.5,
      0,
      null,
      3,
      0.075,
    ]);
    expect(effects[0]?.hours).toBe(3);
    expect(total(h)).toBe(4.5);
  });

  it("exclude takes hours out of every total and the cleaned sum", () => {
    const { hours: h } = applyOverrides(small, [
      ov(1, "exclude", null, { from: all.from, to: all.from }),
    ]);
    expect(h[0]).toMatchObject({ included: false, adj: "exclude" });
    expect(total(h)).toBe(2);
    const { effects } = applyOverrides(small, [
      ov(2, "exclude", null, { from: "2026-01-05 12:00", to: "2026-01-05 12:00" }),
    ]);
    expect(effects[0]?.warning).toBe("No hours with a value in this range.");
  });

  it("real_zero turns gaps and dropouts into a counted 0.00", () => {
    const { hours: h, effects } = applyOverrides(small, [ov(1, "real_zero", null)]);
    expect(h[1]).toMatchObject({ kwh: 0, included: true, cls: "ok" });
    expect(h[2]).toMatchObject({ kwh: 0, included: true, cls: "ok" });
    expect(effects[0]?.hours).toBe(2);
    const none = applyOverrides(small, [
      ov(2, "real_zero", null, { from: all.from, to: all.from }),
    ]);
    expect(none.effects[0]?.warning).toBe("No gap or dropout hours in this range.");
  });

  it("known_total spreads the difference over the missing hours", () => {
    const { hours: h, effects } = applyOverrides(small, [ov(1, "known_total", 5)]);
    expect(h[1]?.kwh).toBe(1);
    expect(h[2]?.kwh).toBe(1);
    expect(h[1]?.adj).toBe("known_total");
    expect(total(h)).toBe(5);
    expect(effects[0]).toMatchObject({ kwhBefore: 3, kwhAfter: 5 });
  });

  it("known_total warns instead of inventing negative or impossible values", () => {
    const below = applyOverrides(small, [ov(1, "known_total", 2)]);
    expect(below.effects[0]?.warning).toMatch(/1\.00 kWh below/);
    expect(below.hours).toEqual(small);
    const noGap = applyOverrides(small, [
      ov(2, "known_total", 9, { from: all.from, to: all.from }),
    ]);
    expect(noGap.effects[0]?.warning).toBe("No gap or dropout hours in this range to fill.");
  });

  it("warns about a range outside the data and applies overrides in order", () => {
    const out = applyOverrides(small, [
      ov(1, "set", 1, { from: "2030-01-01 00:00", to: "2030-01-01 01:00" }),
    ]);
    expect(out.effects[0]?.warning).toBe("The range is outside the data.");
    const ordered = applyOverrides(small, [ov(1, "set", 1), ov(2, "scale", 200)]);
    expect(ordered.hours.every((r) => r.kwh === 2)).toBe(true);
    expect(ordered.hours[0]?.orig).toBe("ok");
  });

  it("validates ranges and values", () => {
    expect(overrideProblem({ ...all, op: "set", value: 1 })).toBeNull();
    expect(overrideProblem({ from: all.to, to: all.from, op: "exclude", value: null })).toMatch(
      /ends before/,
    );
    expect(overrideProblem({ ...all, op: "set", value: null })).toMatch(/needs a value/);
    expect(overrideProblem({ ...all, op: "known_total", value: -1 })).toMatch(/needs a value/);
    expect(overrideProblem({ ...all, op: "exclude", value: 3 })).toMatch(/takes no value/);
    expect(overrideProblem({ ...all, op: "scale", value: 0 })).toMatch(/exclude/);
  });
});

describe("layerChanges", () => {
  it("reports totals per layer and month and each override's effect", () => {
    const ch = layerChanges(small, { overrides: [ov(1, "real_zero", null)], calibrationFactor: 2 });
    expect(round2(ch.totals.raw.measuredKwh)).toBe(3.05);
    expect(ch.totals.cleaned).toEqual({ measuredKwh: 3, countedHours: 2 });
    expect(ch.totals.adjusted).toEqual({ measuredKwh: 3, countedHours: 4 });
    expect(ch.totals.calibrated.measuredKwh).toBe(6);
    expect(ch.months).toHaveLength(1);
    expect(ch.months[0]?.month).toBe("2026-01");
    expect(ch.effects[0]?.hours).toBe(2);
    expect(ch.calibrationFactor).toBe(2);
  });

  it("defaults to no overrides and factor 1", () => {
    const ch = layerChanges(small);
    expect(ch.totals.calibrated).toEqual(ch.totals.cleaned);
    expect(ch.effects).toEqual([]);
  });
});
