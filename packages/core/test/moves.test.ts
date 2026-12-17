import { describe, expect, it } from "vitest";
import { type MonthFigures, movedFigures } from "../src/index.ts";

const f = (o: Partial<MonthFigures>): MonthFigures => ({
  costCad: 100,
  costKind: "estimated",
  kwh: 500,
  measuredKwh: 500,
  meterFillKwh: 0,
  patternFillKwh: 0,
  methods: ["Table R1 from 2026-01-01"],
  ...o,
});

describe("EFC-9 moved figures", () => {
  it("lists each moved month with from, to and why", () => {
    const before = {
      "2026-10": f({}),
      "2026-11": f({ costCad: 142 }),
      "2026-12": f({ kwh: 300, measuredKwh: 300, costCad: 50 }),
      "2027-01": f({ costCad: 80, kwh: 400, measuredKwh: 350, patternFillKwh: 50 }),
      "2027-02": f({ costCad: 70, costKind: "billed", methods: ["Bill 2027-02-01"] }),
    };
    const after = {
      "2026-10": f({}),
      "2026-11": f({ costCad: 151, costKind: "billed", methods: ["Bill 2026-11-01"] }),
      "2026-12": f({ kwh: 320, measuredKwh: 320, costCad: 53 }),
      "2027-01": f({ costCad: 81, kwh: 410, measuredKwh: 350, meterFillKwh: 60 }),
      "2027-02": f({ costCad: 69 }),
      "2027-03": f({}),
    };
    const { moved, newMonths } = movedFigures(before, after);
    expect(newMonths).toEqual(["2027-03"]);
    expect(moved.map((m) => m.text)).toEqual([
      "Nov 2026 coach cost: $142.00 estimated → $151.00 billed (now billed)",
      "Dec 2026 coach kWh: 300.00 measured → 320.00 measured (new clamp readings)",
      "Dec 2026 coach cost: $50.00 estimated → $53.00 estimated (new clamp readings)",
      "Jan 2027 coach kWh: 400.00 estimated → 410.00 estimated (gap estimate changed)",
      "Jan 2027 coach cost: $80.00 estimated → $81.00 estimated (gap estimate changed)",
      "Feb 2027 coach cost: $70.00 billed → $69.00 estimated (no longer billed)",
    ]);
  });

  it("names the new rate method when only the rates changed", () => {
    const { moved } = movedFigures(
      { "2026-05": f({}), "2026-06": f({ methods: undefined }) },
      {
        "2026-05": f({ costCad: 99, methods: ["Fit to 4 bills"] }),
        "2026-06": f({ costCad: 98, methods: undefined }),
      },
    );
    expect(moved.map((m) => m.text)).toEqual([
      "May 2026 coach cost: $100.00 estimated → $99.00 estimated (rates now: Fit to 4 bills)",
      "Jun 2026 coach cost: $100.00 estimated → $98.00 estimated (prices or rates changed)",
    ]);
    expect(movedFigures({ x: f({}) }, {}).moved).toEqual([]);
  });
});
