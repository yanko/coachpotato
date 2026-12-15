import {
  CLOCK_MODES,
  DEFAULT_DQ_SETTINGS,
  HST_SEEDS,
  OER_SEEDS,
  oebHolidaySeeds,
  QUALITY_CLASSES,
  RPP_PRICE_SEEDS,
  TIER_PRORATIONS,
} from "@coachpotato/core";
import { describe, expect, it } from "vitest";
import {
  ClockMode,
  Holiday,
  PercentRow,
  PriceRow,
  QualityClass,
  SensorSettings,
  TierProration,
} from "../src/index.ts";

describe("schema mirrors core", () => {
  it("enums match core constants", () => {
    expect(ClockMode.options).toEqual([...CLOCK_MODES]);
    expect(QualityClass.options).toEqual([...QUALITY_CLASSES]);
    expect(TierProration.options).toEqual([...TIER_PRORATIONS]);
  });

  it("sensor defaults match the DQ engine defaults; role defaults to sub_unit", () => {
    const s = SensorSettings.parse({});
    const { role, voltage, calibrationFactor, clockOffsetMinutes, ...dq } = s;
    expect(role).toBe("sub_unit");
    expect(clockOffsetMinutes).toBeNull();
    expect(voltage).toBe(240);
    expect(calibrationFactor).toBe(1);
    expect(dq).toEqual(DEFAULT_DQ_SETTINGS);
  });

  it("rejects invalid settings", () => {
    expect(SensorSettings.safeParse({ dropoutMinHours: 0 }).success).toBe(false);
    expect(SensorSettings.safeParse({ clockMode: "utc" }).success).toBe(false);
    expect(SensorSettings.safeParse({ clockOffsetMinutes: -900 }).success).toBe(false);
    expect(
      SensorSettings.parse({ clockMode: "fixed_offset", clockOffsetMinutes: -240 }),
    ).toMatchObject({ clockMode: "fixed_offset", clockOffsetMinutes: -240 });
  });

  it("all seeds validate", () => {
    for (const r of RPP_PRICE_SEEDS) expect(PriceRow.parse(r)).toBeTruthy();
    for (const h of oebHolidaySeeds()) expect(Holiday.parse(h)).toBeTruthy();
    for (const p of [...OER_SEEDS, ...HST_SEEDS]) expect(PercentRow.parse(p)).toBeTruthy();
  });

  it("rejects a price row with the wrong periods", () => {
    const bad = { ...RPP_PRICE_SEEDS[0], prices: { tier1: 1, tier2: 2 } };
    expect(PriceRow.safeParse(bad).success).toBe(false);
  });
});
