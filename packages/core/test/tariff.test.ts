import { describe, expect, it } from "vitest";
import {
  analyzeHourly,
  classifyTou,
  classifyUlo,
  coverageFactor,
  cycleThreshold,
  easterSunday,
  energyCost,
  HST_SEEDS,
  holidayDateSet,
  type LocalParts,
  OER_SEEDS,
  oebHolidaySeeds,
  oebHolidays,
  parseEfergyCsv,
  percentFor,
  priceFor,
  priceRowFor,
  RPP_PRICE_SEEDS,
  seasonOf,
  tieredCost,
} from "../src/index.ts";
import { hhCsv, round2 } from "./helpers.ts";

const parts = (date: string, hour: number): LocalParts => {
  const d = Temporal.PlainDate.from(date);
  return {
    date,
    yearMonth: date.slice(0, 7),
    year: d.year,
    month: d.month,
    day: d.day,
    hour,
    dayOfWeek: d.dayOfWeek,
  };
};
const none = new Set<string>();

describe("TAR-2 OEB holidays", () => {
  it("Easter / Good Friday", () => {
    expect(easterSunday(2026).toString()).toBe("2026-04-05");
    expect(oebHolidays(2024).find((h) => h.name === "Good Friday")?.date).toBe("2024-03-29");
    expect(oebHolidays(2027).find((h) => h.name === "Good Friday")?.date).toBe("2027-03-26");
  });

  it("2026 list (fixture window)", () => {
    expect(oebHolidays(2026).map((h) => h.observed)).toEqual([
      "2026-01-01",
      "2026-02-16",
      "2026-04-03",
      "2026-05-18",
      "2026-07-01",
      "2026-08-03",
      "2026-09-07",
      "2026-10-12",
      "2026-12-25",
      "2026-12-28",
    ]);
  });

  it("weekend rule: next weekday that is not a holiday (oeb.ca/node/672)", () => {
    const moved = oebHolidaySeeds()
      .filter((h) => h.date !== h.observed)
      .map((h) => `${h.name}: ${h.date} → ${h.observed}`);
    expect(moved).toEqual([
      "Boxing Day: 2026-12-26 → 2026-12-28",
      "Christmas Day: 2027-12-25 → 2027-12-27",
      "Boxing Day: 2027-12-26 → 2027-12-28",
      "New Year's Day: 2028-01-01 → 2028-01-03",
      "Canada Day: 2028-07-01 → 2028-07-03",
    ]);
    // Christmas on a Sunday with Boxing Day on Monday → Christmas observed Tuesday
    expect(
      oebHolidays(2022)
        .filter((h) => h.date !== h.observed)
        .map((h) => h.observed),
    ).toEqual(["2022-01-03", "2022-12-27"]);
  });

  it("Victoria Day is the Monday before May 25, even when May 25 is a Monday", () => {
    expect(oebHolidays(2026).find((h) => h.name === "Victoria Day")?.date).toBe("2026-05-18");
    expect(oebHolidays(2020).find((h) => h.name === "Victoria Day")?.date).toBe("2020-05-18");
  });

  it("seeds cover 2024–2028, 10 per year", () => {
    expect(oebHolidaySeeds()).toHaveLength(50);
  });
});

describe("TAR-1/2 period classification", () => {
  it("seasons: summer is May 1 – Oct 31 (not the spreadsheet's Jun–Sep)", () => {
    expect([4, 5, 9, 10, 11].map((m) => seasonOf(m))).toEqual([
      "winter",
      "summer",
      "summer",
      "summer",
      "winter",
    ]);
  });

  it("TOU winter / summer weekdays", () => {
    const w = "2026-12-02"; // Wednesday
    expect([6, 7, 10, 11, 16, 17, 18, 19].map((h) => classifyTou(parts(w, h), none))).toEqual([
      "off",
      "on",
      "on",
      "mid",
      "mid",
      "on",
      "on",
      "off",
    ]);
    const s = "2026-05-06"; // Wednesday
    expect([7, 11, 16, 17, 19].map((h) => classifyTou(parts(s, h), none))).toEqual([
      "mid",
      "on",
      "on",
      "mid",
      "off",
    ]);
  });

  it("weekends and holidays are off-peak all day (spreadsheet bug 1)", () => {
    expect(classifyTou(parts("2026-12-05", 8), none)).toBe("off"); // Saturday
    const hol = holidayDateSet(oebHolidays(2026));
    expect(classifyTou(parts("2026-12-28", 8), hol)).toBe("off"); // observed Boxing Day
    expect(classifyTou(parts("2026-12-28", 8), none)).toBe("on");
  });

  it("ULO: overnight every day; weekday 21–23 is mid-peak", () => {
    const wd = "2026-12-02";
    expect([0, 6, 7, 15, 16, 20, 21, 22, 23].map((h) => classifyUlo(parts(wd, h), none))).toEqual([
      "ultra_low",
      "ultra_low",
      "mid",
      "mid",
      "on",
      "on",
      "mid",
      "mid",
      "ultra_low",
    ]);
    expect([3, 7, 17, 22, 23].map((h) => classifyUlo(parts("2026-12-06", h), none))).toEqual([
      "ultra_low",
      "off",
      "off",
      "off",
      "ultra_low",
    ]);
  });
});

describe("TAR-1 prices", () => {
  it("effective-dated lookups; unverified cells are null", () => {
    expect(priceFor("tou", "on", "2026-11-01")).toBe(18.9);
    expect(priceFor("tou", "on", "2026-10-31")).toBe(20.3);
    expect(priceFor("tou", "off", "2024-12-01")).toBe(7.6);
    expect(priceFor("tiered", "tier1", "2026-01-01")).toBeNull();
    expect(priceFor("ulo", "on", "2025-01-01")).toBeNull();
    expect(priceFor("tou", "on", "2020-01-01")).toBeNull();
    expect(priceRowFor("tou", "2024-12-01")?.verified).toBe(false);
    expect(RPP_PRICE_SEEDS.filter((r) => !r.verified)).toHaveLength(4);
  });

  it("OER and HST", () => {
    expect(percentFor(OER_SEEDS, "2026-10-31")).toBe(23.5);
    expect(percentFor(OER_SEEDS, "2026-11-01")).toBe(15.7);
    expect(percentFor(OER_SEEDS, "2025-01-01")).toBeNull();
    expect(percentFor(HST_SEEDS, "2026-11-01")).toBe(13);
  });
});

describe("TAR-5 tiered proration", () => {
  it("cycle spanning seasons: Oct 20 – Nov 19 → 865.59 kWh; tiers applied once to the total", () => {
    const c = cycleThreshold("2026-10-20", "2026-11-19");
    expect(c.parts.map((p) => [p.month, p.season, p.days])).toEqual([
      ["2026-10", "summer", 12],
      ["2026-11", "winter", 19],
    ]);
    expect(round2(c.threshold)).toBe(865.59);
    const cost = tieredCost(1000, c.threshold, 11.2, 13.2);
    expect(round2(cost.tier2Kwh)).toBe(134.41);
    expect(round2(cost.cents / 100)).toBe(114.69);
  });

  it("15 days of a 30-day winter month → 500 kWh; full month → 1,000", () => {
    expect(cycleThreshold("2026-11-01", "2026-11-15").threshold).toBe(500);
    expect(cycleThreshold("2026-11-01", "2026-11-30").threshold).toBe(1000);
  });

  it("daily method is available as a setting", () => {
    const d = cycleThreshold("2026-11-01", "2026-11-30", "daily");
    expect(round2(d.threshold)).toBe(round2((1000 * 12 * 30) / 365));
    expect(() => cycleThreshold("2026-11-02", "2026-11-01")).toThrow();
  });

  it("coverage factor is capped at 1", () => {
    expect(coverageFactor(181, 744)).toBeCloseTo(0.2433, 4);
    expect(coverageFactor(800, 744)).toBe(1);
    expect(() => coverageFactor(1, 0)).toThrow();
  });

  it("tier below threshold", () => {
    expect(tieredCost(100, 500, 11.2, 13.2)).toEqual({ cents: 1120, tier1Kwh: 100, tier2Kwh: 0 });
  });
});

describe("energyCost", () => {
  it("reports unpriced kWh when the price needs verification", () => {
    const dq = analyzeHourly(parseEfergyCsv(hhCsv("2026-01-05 00:00", [1, 1, 1])).rows);
    const r = energyCost(dq.hours, { clockMode: "device_standard_time", holidays: none });
    expect(r.tou.unpricedKwh).toBe(0);
    expect(r.tiered.unpricedKwh).toBe(3); // 2025-11 → 2026-10 tiered prices are null
    expect(r.tiered.months[0]?.priced).toBe(false);
    const ulo = energyCost(
      analyzeHourly(parseEfergyCsv(hhCsv("2025-01-06 00:00", [1])).rows).hours,
      {
        clockMode: "device_standard_time",
        holidays: none,
      },
    );
    expect(ulo.ulo.unpricedKwh).toBe(1);
  });
});
