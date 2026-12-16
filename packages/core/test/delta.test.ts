/** ING-10 delta computation, on the synthetic rolling-window export pair (sensor 000000). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeDelta, describeDelta, parseEfergyCsv, previewDelta } from "../src/index.ts";

const DIR = join(import.meta.dirname, "../../../tests/fixtures/synthetic/rolling");
const read = (day: string, f: string) => {
  const p = parseEfergyCsv(readFileSync(join(DIR, day, `${f}.CSV`)));
  const m = new Map<string, number[]>();
  for (const r of p.rows) m.set(r.deviceText, [...(m.get(r.deviceText) ?? []), r.kwh]);
  return m;
};
const stored = (m: Map<string, number[]>) =>
  new Map([...m].map(([k, v]) => [k, v.at(-1) ?? 0] as [string, number]));

describe("ING-10 import delta", () => {
  it("rolling window: day 2 adds 27 hours and keeps the 24 it dropped", () => {
    const d1 = read("day1", "HH");
    const d2 = read("day2", "HH");
    const before = stored(d1);
    // Stored after = union (raw rows are immutable: the dropped hours stay).
    const after = new Map(before);
    for (const [k, v] of stored(d2)) if (!after.has(k)) after.set(k, v);
    const d = computeDelta("000000", "hour", before, after, 0, 0);
    expect(d).toMatchObject({ new: 27, changed: 0, removed: 0, conflictsAdded: 0, preview: false });
    expect(d.unchanged).toBe(before.size);
    expect(d.rangeBefore?.start).toBe("2025-12-14 00:00");
    expect(d.rangeAfter).toEqual({ start: "2025-12-14 00:00", end: "2026-12-11 14:00" });
    const newKwh = [...after].filter(([k]) => !before.has(k)).reduce((s, [, v]) => s + v, 0);
    expect(d.kwhAdded).toBeCloseTo(newKwh, 3);
    expect(describeDelta(d)).toMatch(
      /^Added 27 hours \([\d.]+ kWh\); 8,\d{3} earlier hours unchanged; no new conflicts; data now runs through 2026-12-11 14:00\.$/,
    );

    const p = previewDelta("000000", "hour", before, d2);
    expect(p).toMatchObject({ new: 27, conflictsAdded: 0, preview: true });
    expect(p.unchanged).toBe(d2.size - 27);
    expect(p.kwhAdded).toBeCloseTo(d.kwhAdded, 3);
    expect(p.rangeAfter?.end).toBe("2026-12-11 14:00");
    expect(describeDelta(p)).toMatch(
      /^Will add 27 hours .*data will run through 2026-12-11 14:00\.$/,
    );
  });

  it("DD moves one day; MM is identical", () => {
    const dd = previewDelta("000000", "day", stored(read("day1", "DD")), read("day2", "DD"));
    expect(dd).toMatchObject({ new: 1, unchanged: 29, conflictsAdded: 0 });
    const mm = previewDelta("000000", "month", stored(read("day1", "MM")), read("day2", "MM"));
    expect(mm.new).toBe(0);
    expect(describeDelta(mm)).toBe("No change: all 23 months are already stored.");
  });

  it("counts changed, removed and conflicts, and words them", () => {
    const before = new Map([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
    const after = new Map([
      ["a", 1],
      ["b", 2.5],
      ["d", 4],
    ]);
    const d = computeDelta("s", "day", before, after, 1, 3);
    expect(d).toMatchObject({ new: 1, changed: 1, unchanged: 1, removed: 1, conflictsAdded: 2 });
    expect(d.kwhAdded).toBeCloseTo(1.5, 6);
    expect(describeDelta(d)).toBe(
      "Added 1 day (1.50 kWh); 1 earlier day unchanged; 1 changed; 1 removed; 2 new conflicts; data now runs through d.",
    );
    const one = computeDelta("s", "month", new Map([["a", 1]]), new Map([["a", 2]]), 0, 1);
    expect(describeDelta(one)).toBe("Added no new months; 1 changed; 1 new conflict.");
    expect(describeDelta(computeDelta("s", "hour", new Map(), new Map(), 0, 0))).toBe("No change.");
    const pv = previewDelta("s", "hour", new Map([["a", 1]]), new Map([["a", [9]]]));
    expect(describeDelta(pv)).toBe(
      "Will add no new hours; 1 disagree with stored values (conflicts).",
    );
    const first = previewDelta("s", "hour", new Map(), new Map([["x", [1]]]));
    expect(first.rangeAfter).toEqual({ start: "x", end: "x" });
  });

  it("shows a meter's UTC key as Toronto time", () => {
    const d = computeDelta(
      "meter",
      "hour",
      new Map(),
      new Map([["2026-05-01T03:00:00.000Z", 1]]),
      0,
      0,
    );
    expect(describeDelta(d)).toContain("data now runs through 2026-04-30 23:00 (Toronto)");
  });
});
