import { describe, expect, it } from "vitest";
import { billEnergy, billFromComponents, impliedRates } from "../src/index.ts";

describe("bill arithmetic (OER and HST on the same pre-rebate subtotal)", () => {
  it("computes subtotal, rebate, tax and total (synthetic rates)", () => {
    expect(
      billFromComponents({
        energyCad: 105,
        deliveryCad: 80,
        regulatoryCad: 6,
        oerRate: 0.2,
        hstRate: 0.13,
      }),
    ).toEqual({ subtotalCad: 191, oerCad: -38.2, hstCad: 24.83, totalCad: 177.63 });
    expect(
      billFromComponents({
        energyCad: 10,
        deliveryCad: 0,
        regulatoryCad: 0,
        oerRate: null,
        hstRate: 0.13,
      }),
    ).toEqual({ subtotalCad: 10, oerCad: 0, hstCad: 1.3, totalCad: 11.3 });
  });

  it("sums every energy line and recovers implied rates", () => {
    expect(billEnergy({ ultraLow: 1, tier1: 2, tier2: 3, offPeak: 0.5 })).toBe(6.5);
    expect(impliedRates({})).toEqual({
      subtotalCad: 0,
      oerRate: null,
      hstRate: null,
      residualCad: null,
    });
    expect(impliedRates({ offPeak: 100, oer: -20, hst: 13, totalCharges: 93.01 })).toEqual({
      subtotalCad: 100,
      oerRate: 0.2,
      hstRate: 0.13,
      residualCad: -0.01,
    });
  });
});
