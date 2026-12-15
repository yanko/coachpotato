import { describe, expect, it } from "vitest";
import {
  addDeviceHours,
  clockLabel,
  clockOffset,
  deviceToInstant,
  formatOffset,
  type HourRecord,
  hoursInLocalMonth,
  instantToDeviceText,
  offsetDetection,
  pearson,
  pricingParts,
  sameClock,
} from "../src/index.ts";

const hour = (deviceText: string, kwh: number | null, included = true): HourRecord =>
  ({
    deviceText,
    kwh,
    raw: kwh === null ? [] : [kwh],
    cls: kwh === null ? "gap" : "ok",
    included,
    duplicate: false,
  }) as HourRecord;

describe("fixed-offset clock mode", () => {
  const edt = { mode: "fixed_offset", offsetMinutes: -240 } as const;
  it("maps device text through a fixed offset, both ways", () => {
    expect(deviceToInstant("2026-01-15 00:00", edt).toString()).toBe("2026-01-15T04:00:00Z");
    expect(instantToDeviceText("2026-01-15T04:00:00Z", edt)).toBe("2026-01-15 00:00");
    expect(instantToDeviceText("2026-07-01T04:00:00Z", "local_with_dst")).toBe("2026-07-01 00:00");
    expect(formatOffset(330)).toBe("+05:30");
    expect(clockOffset("device_standard_time")).toBe("-05:00");
    expect(clockOffset("local_with_dst")).toBeNull();
    expect(() => clockOffset("fixed_offset")).toThrow(/offset minutes/);
    expect(clockLabel(edt)).toBe("UTC−04:00 all year");
    expect(clockLabel("local_with_dst")).toMatch(/DST/);
  });
  it("prices a UTC−4 clock in real Toronto time (an hour earlier in winter, same in summer)", () => {
    expect(pricingParts("2026-01-15 08:00", edt).hour).toBe(7);
    expect(pricingParts("2026-07-15 08:00", edt).hour).toBe(8);
    expect(hoursInLocalMonth("2026-03", edt)).toBe(743);
  });
});

describe("offset detection", () => {
  it("pearson handles short and flat series", () => {
    expect(pearson([1, 2], [1, 2])).toBeNull();
    expect(pearson([1, 1, 1], [1, 2, 3])).toBeNull();
    expect(pearson([1, 2, 3], [2, 4, 6])).toBeCloseTo(1);
  });

  it("finds the clock that lines a sub-meter up with a shared meter", () => {
    // Synthetic: a clamp on fixed UTC−4 sees a spiky load; the meter adds a steady base.
    const clamp: HourRecord[] = [];
    const meter: { startUtc: string; kwh: number }[] = [];
    let t = "2026-01-10 00:00";
    for (let i = 0; i < 24 * 20; i++) {
      const kwh = ((i * 7919) % 13) / 4 + (i % 24 === 18 ? 3 : 0);
      clamp.push(hour(t, kwh));
      const utc = deviceToInstant(t, { mode: "fixed_offset", offsetMinutes: -240 }).toString();
      meter.push({ startUtc: utc, kwh: kwh + 0.8 + (i % 5) / 10 });
      t = addDeviceHours(t, 1);
    }
    clamp.push(hour(t, null), hour(addDeviceHours(t, 1), 9, false));
    const d = offsetDetection(clamp, meter);
    expect(d.best?.clock).toEqual({ mode: "fixed_offset", offsetMinutes: -240 });
    expect(d.best?.r).toBeGreaterThan(0.95);
    expect(d.best?.n).toBe(480);
    expect(d.candidates).toHaveLength(7);
    // In January Toronto local time is UTC−5: a poorer match.
    const local = d.candidates.find((c) => c.clock.mode === "local_with_dst");
    expect(local?.r ?? 1).toBeLessThan(d.best?.r ?? 0);
    expect(offsetDetection([], meter).best).toBeNull();
    // Too few joined hours: ranked, but nothing is called best.
    const short = offsetDetection(clamp.slice(0, 100), meter);
    expect(short.best).toBeNull();
    expect(short.candidates[0]?.n).toBe(100);
    expect(
      sameClock({ mode: "device_standard_time" }, { mode: "fixed_offset", offsetMinutes: -300 }),
    ).toBe(true);
    expect(
      sameClock({ mode: "local_with_dst" }, { mode: "fixed_offset", offsetMinutes: -300 }),
    ).toBe(false);
  });
});
