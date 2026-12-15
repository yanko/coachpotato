import { describe, expect, it } from "vitest";
import {
  addDeviceHours,
  daysInMonth,
  deviceHoursBetween,
  deviceToInstant,
  dstStatus,
  dstTransitions,
  hoursInLocalMonth,
  parseDeviceHour,
  pricingParts,
} from "../src/index.ts";

describe("device time", () => {
  it("parses and validates hourly text", () => {
    expect(parseDeviceHour("2026-03-08 02:00").hour).toBe(2);
    expect(() => parseDeviceHour("2026-02-30 00:00")).toThrow();
    expect(() => parseDeviceHour("2026-02-01")).toThrow(/hourly/);
  });

  it("naive hour arithmetic ignores DST (device space)", () => {
    expect(addDeviceHours("2026-03-08 01:00", 1)).toBe("2026-03-08 02:00");
    expect(deviceHoursBetween("2025-12-15 00:00", "2026-12-10 11:00")).toBe(8651);
  });

  it("device_standard_time: fixed EST → real Toronto time (+1 h in DST)", () => {
    expect(deviceToInstant("2026-07-01 10:00", "device_standard_time").toString()).toBe(
      "2026-07-01T15:00:00Z",
    );
    expect(pricingParts("2026-07-01 10:00", "device_standard_time")).toMatchObject({
      date: "2026-07-01",
      hour: 11,
    });
    expect(pricingParts("2026-12-01 10:00", "device_standard_time")).toMatchObject({
      hour: 10,
      dayOfWeek: 2,
    });
    // the last summer-time device hour of Oct 31 crosses into November local time
    expect(pricingParts("2026-10-31 23:00", "device_standard_time").yearMonth).toBe("2026-11");
  });

  it("local_with_dst: device wall clock is the local frame", () => {
    expect(pricingParts("2026-07-01 10:00", "local_with_dst")).toMatchObject({ hour: 10 });
    expect(deviceToInstant("2026-07-01 10:00", "local_with_dst").toString()).toBe(
      "2026-07-01T14:00:00Z",
    );
  });

  it("DST status and transitions in America/Toronto", () => {
    expect(dstStatus(parseDeviceHour("2026-03-08 02:00"))).toBe("nonexistent");
    expect(dstStatus(parseDeviceHour("2026-11-01 01:00"))).toBe("ambiguous");
    expect(dstStatus(parseDeviceHour("2026-07-01 12:00"))).toBe("normal");
    expect(dstTransitions("2025-12-14", "2026-12-14")).toEqual([
      { kind: "spring_forward", date: "2026-03-08", hour: 2 },
      { kind: "fall_back", date: "2026-11-01", hour: 1 },
    ]);
    expect(dstTransitions("2026-03-09", "2026-10-31")).toEqual([]);
  });

  it("month lengths in hours", () => {
    expect(daysInMonth("2026-02")).toBe(28);
    expect(hoursInLocalMonth("2026-03", "device_standard_time")).toBe(743);
    expect(hoursInLocalMonth("2026-11", "device_standard_time")).toBe(721);
    expect(hoursInLocalMonth("2026-07", "device_standard_time")).toBe(744);
    expect(hoursInLocalMonth("2026-03", "local_with_dst")).toBe(744);
  });
});
