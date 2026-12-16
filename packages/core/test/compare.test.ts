import { describe, expect, it } from "vitest";
import { type DayKwh, meterDataStale, recentChange } from "../src/analytics/compare.ts";

const day = (i: number, kwh: number | null, includedHours = 24): DayKwh => ({
  date: `2026-01-${String(i + 1).padStart(2, "0")}`,
  kwh,
  includedHours: kwh === null ? 0 : includedHours,
});

describe("recentChange", () => {
  it("compares the last window with the one before it", () => {
    const s = [
      ...Array.from({ length: 3 }, (_, i) => day(i, 10)),
      ...[3, 4, 5].map((i) => day(i, 12)),
    ];
    const r = recentChange(s, 3);
    expect(r?.previous).toEqual({
      from: "2026-01-01",
      to: "2026-01-03",
      avgDailyKwh: 10,
      coverage: 1,
    });
    expect(r?.current.avgDailyKwh).toBe(12);
    expect(r?.change).toBeCloseTo(0.2, 12);
  });

  it("averages per measured hour, so partial days don't read as low days", () => {
    const s = [day(0, 10), day(1, 10), day(2, 5, 12), day(3, 10)];
    expect(recentChange(s, 2)?.current.avgDailyKwh).toBeCloseTo(10, 12);
    expect(recentChange(s, 2)?.current.coverage).toBeCloseTo(0.75, 12);
  });

  it("has no average for a mostly-missing window, and then no change", () => {
    const s = [day(0, 10), day(1, 10), day(2, null), day(3, 3, 6)];
    const r = recentChange(s, 2);
    expect(r?.current.avgDailyKwh).toBeNull();
    expect(r?.change).toBeNull();
  });

  it("needs two full windows and a non-zero baseline", () => {
    expect(recentChange([day(0, 1), day(1, 1), day(2, 1)], 2)).toBeNull();
    expect(recentChange([day(0, 1)], 0)).toBeNull();
    expect(recentChange([day(0, 0), day(1, 4)], 1)?.change).toBeNull();
  });
});

describe("meterDataStale", () => {
  const last = "2026-04-30T03:00:00Z"; // the hour ends at 04:00Z
  const end = Date.parse("2026-04-30T04:00:00Z");
  const day = 86_400_000;
  it("is fresh up to and including 35 days after the last hour ends", () => {
    expect(meterDataStale(last, end)).toBe(false);
    expect(meterDataStale(last, end + 35 * day)).toBe(false);
  });
  it("is stale after 35 days", () => {
    expect(meterDataStale(last, end + 35 * day + 1)).toBe(true);
  });
  it("takes another limit", () => {
    expect(meterDataStale(last, end + 8 * day, 7)).toBe(true);
  });
  it("treats an unreadable time as not stale", () => {
    expect(meterDataStale("not a time", end)).toBe(false);
  });
});
