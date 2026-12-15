import { describe, expect, it } from "vitest";
import {
  analyzeHourly,
  crossCheckDaily,
  crossCheckMonthly,
  hardCapKwh,
  median,
  missingMonths,
  parseEfergyCsv,
  percentile,
  type RawHourRow,
  rebuildMonthly,
  resolveDuplicate,
  summarize,
} from "../src/index.ts";
import { fixture, hhCsv, round2 } from "./helpers.ts";

const rows = (start: string, values: readonly number[]): RawHourRow[] =>
  parseEfergyCsv(hhCsv(start, values)).rows;

const base = (n: number, v = 1) => Array.from({ length: n }, () => v);

describe("helpers", () => {
  it("resolveDuplicate keeps the later row unless it is 0 and another is non-zero", () => {
    expect(resolveDuplicate([0.55, 0.19])).toBe(0.19);
    expect(resolveDuplicate([0, 0.72])).toBe(0.72);
    expect(resolveDuplicate([0.72, 0])).toBe(0.72);
    expect(resolveDuplicate([0, 0])).toBe(0);
    expect(() => resolveDuplicate([])).toThrow();
  });

  it("percentile and median", () => {
    expect(percentile([1, 2, 3, 4, 5], 0.05)).toBe(1);
    expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(() => percentile([], 0.5)).toThrow();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });

  it("hard cap = amps × volts / 1000", () => {
    expect(hardCapKwh({ serviceAmps: 200, serviceVolts: 240 })).toBe(48);
  });
});

describe("analyzeHourly: synthetic rules", () => {
  it("returns empty for no rows", () => {
    expect(analyzeHourly([]).hours).toEqual([]);
  });

  it("gaps, dropouts (≥ N zeros), short zero runs stay ok", () => {
    const r = rows("2026-01-05 00:00", [1, 1, 0, 0, 1, 0, 0, 0, 1, 1]);
    const withGap = r
      .filter((x) => x.deviceText !== "2026-01-05 09:00")
      .concat(rows("2026-01-05 12:00", [1]));
    const dq = analyzeHourly(withGap);
    const cls = dq.hours.map((h) => h.cls);
    expect(cls.slice(2, 4)).toEqual(["ok", "ok"]); // 2 zeros < N=3
    expect(cls.slice(5, 8)).toEqual(["dropout", "dropout", "dropout"]);
    expect(dq.hours.filter((h) => h.cls === "gap").map((h) => h.deviceText)).toEqual([
      "2026-01-05 09:00",
      "2026-01-05 10:00",
      "2026-01-05 11:00",
    ]);
    expect(dq.issues.filter((i) => i.kind === "dropout")).toHaveLength(1);
    expect(
      analyzeHourly(r, { dropoutMinHours: 2 }).issues.filter((i) => i.kind === "dropout"),
    ).toHaveLength(2);
  });

  it("edge rule (a): below edgeFactor × p05, with fallback when the month is thin", () => {
    // 200 ok hours at 1.0 → p05 = 1.0 → cutoff 0.5
    const vals = [...base(200), 0.4, 0, 0, 0, 0.6, ...base(10)];
    const dq = analyzeHourly(rows("2026-01-01 00:00", vals));
    const edges = dq.hours.filter((h) => h.cls === "suspect_edge");
    expect(edges.map((h) => [h.kwh, h.included])).toEqual([
      [0.4, false],
      [0.6, true],
    ]);
    expect(edges[0]?.note).toMatch(/0\.5 × p05 1/);
    // thin month: fallback 0.3 kWh
    const thin = analyzeHourly(rows("2026-01-01 00:00", [1, 1, 0.25, 0, 0, 0, 0.35, 1]));
    expect(thin.hours.filter((h) => h.cls === "suspect_edge").map((h) => h.included)).toEqual([
      false,
      true,
    ]);
    expect(thin.hours[2]?.note).toMatch(/fallback/);
  });

  it("edge rule (b): duplicate with both values > 0 differing > 2×", () => {
    const r = rows("2026-01-01 00:00", [1, 1, 1, 0, 0, 0]);
    const dup = (deviceText: string, kwh: number): RawHourRow => ({ deviceText, kwh });
    const dq = analyzeHourly([
      ...r,
      dup("2026-01-01 06:00", 0.9),
      dup("2026-01-01 06:00", 0.4),
      dup("2026-01-01 07:00", 1),
    ]);
    const e = dq.hours.find((h) => h.deviceText === "2026-01-01 06:00");
    expect(e).toMatchObject({ cls: "suspect_edge", kwh: 0.4, included: false, duplicate: true });
    expect(e?.note).toMatch(/disagree/);
    // a zero paired with a reading is the normal dropout case → kept
    const z = analyzeHourly([
      ...r,
      dup("2026-01-01 06:00", 0),
      dup("2026-01-01 06:00", 0.9),
      dup("2026-01-01 07:00", 1),
    ]);
    expect(z.hours.find((h) => h.deviceText === "2026-01-01 06:00")).toMatchObject({
      kwh: 0.9,
      included: true,
    });
  });

  it("outliers: hard cap excluded, robust z flagged but counted", () => {
    const weeks = 9 * 168;
    const vals = Array.from({ length: weeks }, () => 1);
    vals[4 * 168 + 10] = 60; // above the 48 kWh/h cap
    vals[4 * 168 + 20] = 9; // ordinary hour-of-week ≈ 1 → z = 0.6745 × 8 / 1 ≈ 5.4 < 6
    vals[4 * 168 + 30] = 12; // z ≈ 7.4 > 6
    const dq = analyzeHourly(rows("2026-01-05 00:00", vals));
    const at = (i: number) => dq.hours[4 * 168 + i];
    expect(at(10)).toMatchObject({ cls: "outlier", included: false });
    expect(at(20)?.cls).toBe("ok");
    expect(at(30)).toMatchObject({ cls: "outlier", included: true });
    expect(dq.issues.filter((i) => i.kind === "outlier").map((i) => i.excluded)).toEqual([
      true,
      false,
    ]);
    // too few comparison weeks → no soft check
    expect(analyzeHourly(rows("2026-01-05 00:00", [...base(30), 12])).hours.at(-1)?.cls).toBe("ok");
  });

  it("flat-lines: identical non-zero value for ≥ 6 h", () => {
    const dq = analyzeHourly(
      rows("2026-01-01 00:00", [1, 2.5, 2.5, 2.5, 2.5, 2.5, 2.5, 1, 3, 3, 3, 1]),
    );
    expect(dq.hours.filter((h) => h.cls === "flatline")).toHaveLength(6);
    const f = dq.issues.find((i) => i.kind === "flatline");
    expect(f).toMatchObject({
      start: "2026-01-01 01:00",
      end: "2026-01-01 06:00",
      hours: 6,
      kwhAffected: 15,
    });
  });

  it("DST: a device that follows DST is reported in device_standard_time mode", () => {
    const spring = rows("2026-03-08 00:00", base(6)).filter(
      (r) => r.deviceText !== "2026-03-08 02:00",
    );
    const fall = rows("2026-11-01 00:00", base(4));
    const dq = analyzeHourly([...spring, ...fall, { deviceText: "2026-11-01 01:00", kwh: 1 }]);
    expect(dq.issues.filter((i) => i.kind === "dst_anomaly").map((i) => i.start)).toEqual([
      "2026-03-08 02:00",
      "2026-11-01 01:00",
    ]);
  });

  it("DST: a device that ignores DST is reported in local_with_dst mode", () => {
    const varied = [1.1, 1.2, 1.3, 1.4, 1.5, 1.6];
    const dq = analyzeHourly(
      [...rows("2026-03-08 00:00", varied), ...rows("2026-11-01 00:00", base(4))],
      {
        clockMode: "local_with_dst",
      },
    );
    expect(dq.hours.find((h) => h.deviceText === "2026-03-08 02:00")?.cls).toBe("dst_ambiguous");
    expect(dq.issues.filter((i) => i.kind === "dst_anomaly")).toHaveLength(2);
  });
});

describe("cross-checks", () => {
  it("daily and monthly mismatches beyond 0.05 kWh are reported", () => {
    const hh = rows("2026-01-01 00:00", base(24 * 31 + 5));
    const dd = crossCheckDaily(hh, [
      { period: "2026-01-01", kwh: 24 },
      { period: "2026-01-02", kwh: 24.1 },
      { period: "2026-02-01", kwh: 5 },
    ]);
    expect(dd.compared).toEqual(["2026-01-01", "2026-01-02"]);
    expect(dd.skipped).toEqual(["2026-02-01"]);
    expect(dd.mismatches).toEqual([
      { period: "2026-01-02", rollupKwh: 24.1, hourlyKwh: 24, diff: expect.closeTo(-0.1) },
    ]);
    const mm = crossCheckMonthly(hh, [
      { period: "2026-01", kwh: 700 },
      { period: "2026-02", kwh: 5 },
    ]);
    expect(mm.compared).toEqual(["2026-01"]);
    expect(mm.mismatches).toHaveLength(1);
    expect(crossCheckMonthly([], [{ period: "2026-01", kwh: 1 }]).skipped).toEqual(["2026-01"]);
  });

  it("missingMonths and rebuildMonthly sources", () => {
    expect(missingMonths([])).toEqual([]);
    expect(
      missingMonths([
        { period: "2026-01", kwh: 1 },
        { period: "2026-04", kwh: 1 },
      ]),
    ).toEqual(["2026-02", "2026-03"]);
  });
});

/**
 * SPEC §7 structure goldens on the synthetic clamp export (scripts/fixtures/site.mjs builds each
 * quirk on purpose; the numbers below follow from that construction).
 */
describe("synthetic fixtures: SPEC §7 structure goldens", () => {
  const hh = parseEfergyCsv(fixture("HH.CSV")).rows;
  const dd = parseEfergyCsv(fixture("DD.CSV")).rows.map((r) => ({
    period: r.deviceText,
    kwh: r.kwh,
  }));
  const mm = parseEfergyCsv(fixture("MM.CSV")).rows.map((r) => ({
    period: r.deviceText,
    kwh: r.kwh,
  }));
  const dq = analyzeHourly(hh);
  const count = (cls: string) => dq.hours.filter((h) => h.cls === cls).length;
  const issues = (kind: string) => dq.issues.filter((i) => i.kind === kind);

  it("range, rows, expected hours (360 days × 24 + 12; − 189 gap rows + 2 duplicate rows)", () => {
    expect(hh).toHaveLength(8465);
    expect(dq.hours[0]?.deviceText).toBe("2025-12-15 00:00");
    expect(dq.hours.at(-1)?.deviceText).toBe("2026-12-10 11:00");
    expect(dq.hours).toHaveLength(8652);
  });

  it("one 189 h gap", () => {
    expect(issues("gap")).toEqual([
      {
        kind: "gap",
        start: "2026-03-09 12:00",
        end: "2026-03-17 08:00",
        hours: 189,
        kwhAffected: 0,
        excluded: true,
      },
    ]);
  });

  it("340 raw zero rows; 339 dropout hours after resolution (39 + 300)", () => {
    expect(hh.filter((r) => r.kwh === 0)).toHaveLength(340);
    expect(count("dropout")).toBe(339);
    expect(issues("dropout").map((i) => [i.start, i.end, i.hours])).toEqual([
      ["2026-04-11 21:00", "2026-04-13 11:00", 39],
      ["2026-08-20 21:00", "2026-09-02 08:00", 300],
    ]);
  });

  it("two duplicates; 2026-04-13 has 25 rows", () => {
    expect(issues("duplicate").map((i) => [i.start, i.detail])).toEqual([
      ["2026-03-17 09:00", "raw 2.35 / 0.95 → kept 0.95"],
      ["2026-04-13 12:00", "raw 0 / 0.49 → kept 0.49"],
    ]);
    expect(hh.filter((r) => r.deviceText.startsWith("2026-04-13"))).toHaveLength(25);
  });

  it("6 suspect edges; exactly 0.95 (rule b) and 0.07 (rule a) excluded", () => {
    const edges = dq.hours.filter((h) => h.cls === "suspect_edge");
    expect(edges.map((h) => [h.deviceText, h.kwh, h.included])).toEqual([
      ["2026-03-09 11:00", 1.05, true],
      ["2026-03-17 09:00", 0.95, false],
      ["2026-04-11 20:00", 0.07, false],
      ["2026-04-13 12:00", 0.49, true],
      ["2026-08-20 20:00", 0.9, true],
      ["2026-09-02 09:00", 0.29, true],
    ]);
    expect(edges[1]?.note).toMatch(/disagree/);
    expect(edges[2]?.note).toMatch(/below cutoff 0\.305/);
  });

  it("no flat-lines, no DST anomalies, no outliers", () => {
    expect(issues("flatline")).toEqual([]);
    expect(issues("dst_anomaly")).toEqual([]);
    expect(issues("outlier")).toEqual([]);
  });

  it("totals and coverage", () => {
    const s = summarize(dq);
    expect(round2(s.totals.rawKwh)).toBe(9538.93);
    expect(round2(s.totals.cleanedKwh)).toBe(9536.58);
    expect(round2(s.totals.measuredKwh)).toBe(9535.56);
    expect(s.totals.includedHours).toBe(8122);
    expect(round2(s.totals.coverage * 100)).toBe(93.87);
    const cov = Object.fromEntries(
      s.months.map((m) => [m.month, Math.round(m.coverage * 1000) / 10]),
    );
    expect(cov).toMatchObject({
      "2025-12": 100,
      "2026-03": 74.5,
      "2026-04": 94.4,
      "2026-08": 64.1,
      "2026-09": 95.4,
      "2026-12": 100,
    });
    expect(s.months.filter((m) => m.incomplete).map((m) => m.month)).toEqual([
      "2026-03",
      "2026-08",
    ]);
  });

  it("DD = Σ raw HH for all 30 days; MM = Σ raw HH for every full month", () => {
    const d = crossCheckDaily(hh, dd);
    expect(d.compared).toHaveLength(30);
    expect(d.mismatches).toEqual([]);
    const m = crossCheckMonthly(hh, mm);
    expect(m.compared).toEqual([
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
    ]);
    expect(m.mismatches).toEqual([]);
  });

  it("MM gap 2026-06; monthly rebuild prefers full HH, falls back to MM", () => {
    expect(missingMonths(mm)).toEqual(["2026-06"]);
    const months = Object.fromEntries(rebuildMonthly(dq, mm).map((m) => [m.month, m]));
    expect(months["2024-12"]).toMatchObject({ source: "mm", kwh: 1232.16, coverage: null });
    expect(months["2025-12"]).toMatchObject({ source: "mm", kwh: 1372.41 });
    expect(months["2026-06"]).toMatchObject({ source: "hh", mmKwh: null, incomplete: false });
    expect(round2(months["2026-06"]?.kwh ?? 0)).toBe(478.57);
    expect(months["2026-03"]).toMatchObject({ source: "hh", incomplete: true, mmKwh: 802.08 });
    expect(round2((months["2026-03"]?.coverage ?? 0) * 100)).toBe(74.46);
    expect(months["2026-12"]).toMatchObject({ source: "hh", incomplete: true, mmKwh: null });
  });
});
