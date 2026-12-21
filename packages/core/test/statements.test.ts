/**
 * Tenant statements (SPEC §4.16): cents allocation, periods, true-up and the document model.
 */
import { describe, expect, it } from "vitest";
import type { CostRow } from "../src/analytics/statement.ts";
import {
  addressLines,
  BILL_COLUMNS,
  billRows,
  buildStatementDoc,
  type FixedChargeChoice,
  fmtCents,
  fmtSignedCents,
  glanceLines,
  type StatementInput,
} from "../src/statements/doc.ts";
import {
  allocateCents,
  LINE_KEYS,
  type LineValues,
  lineValues,
  nextSequence,
  statementNumber,
  trueUp,
  zeroLines,
} from "../src/statements/money.ts";
import {
  daysIn,
  fmtDate,
  lastCompleteMonth,
  lastYearRange,
  monthInitials,
  monthRange,
  monthsEnding,
  overlaps,
  periodLabel,
  previousRange,
  shortRange,
} from "../src/statements/periods.ts";

/** Minimal coach total row for document / money tests. */
function row(partial: Partial<CostRow> & Pick<CostRow, "totalCad" | "byPeriod">): CostRow {
  const byPeriod = partial.byPeriod;
  const energyCad =
    partial.energyCad ?? byPeriod.off.energyCad + byPeriod.mid.energyCad + byPeriod.on.energyCad;
  const deliveryCad = partial.deliveryCad ?? 10;
  const regulatoryCad = partial.regulatoryCad ?? 2;
  const oerCad = partial.oerCad ?? -3;
  const hstCad = partial.hstCad ?? 1.17;
  const fixedChargeCad = partial.fixedChargeCad ?? null;
  const subtotalCad = energyCad + deliveryCad + regulatoryCad;
  return {
    key: "total",
    from: "2026-11-01",
    to: "2026-11-30",
    days: 30,
    hours: 720,
    measuredHours: 720,
    coverage: 1,
    kwhProvenance: "measured",
    costProvenance: partial.costProvenance ?? "billed",
    billedShare: partial.billedShare ?? 1,
    kwh: partial.kwh ?? 100,
    kwhBySource: partial.kwhBySource ?? { measured: 100, meter: 0, pattern: 0 },
    byPeriod,
    energyCad,
    deliveryCad,
    regulatoryCad,
    subtotalCad,
    oerCad,
    hstCad,
    usageAllInCad: subtotalCad + oerCad + hstCad,
    estimateUsageAllInCad: subtotalCad + oerCad + hstCad,
    billedMinusEstimateCad: 0,
    methods: partial.methods ?? ["Bill 2026-11-01"],
    fixedChargeAccountCad: 40,
    fixedChargeCad,
    totalCad: partial.totalCad,
    meterKwh: 400,
    kwhShare: 0.25,
    energyCostShare: 0.25,
    unpricedDates: [],
  };
}

const SAMPLE_PERIOD = {
  off: { kwh: 50, energyCad: 5, allInCad: 6 },
  mid: { kwh: 30, energyCad: 4.5, allInCad: 5.4 },
  on: { kwh: 20, energyCad: 4, allInCad: 4.8 },
};

describe("allocateCents", () => {
  it("makes lines add up exactly to the rounded total", () => {
    const values = [1.004, 2.004, 3.004];
    const cents = allocateCents(values);
    expect(cents.reduce((s, c) => s + c, 0)).toBe(
      Math.round(values.reduce((s, v) => s + v, 0) * 100),
    );
    // Floors 100/200/300; one leftover cent goes to the first tied remainder (index 0).
    expect(cents).toEqual([101, 200, 300]);
  });

  it("keeps every line within a cent of its exact value", () => {
    const values = [0.1, 0.2, 0.3];
    const cents = allocateCents(values, 60);
    for (let i = 0; i < values.length; i++) {
      expect(Math.abs((cents[i] as number) - (values[i] as number) * 100)).toBeLessThanOrEqual(1);
    }
    expect(cents.reduce((s, c) => s + c, 0)).toBe(60);
  });

  it("returns [] for an empty list", () => {
    expect(allocateCents([])).toEqual([]);
  });
});

describe("lineValues / trueUp / numbering", () => {
  it("maps a CostRow to statement lines that sum to totalCad", () => {
    // 5+4.5+4 + 10 + 2 − 3 + 1.17 + 4 = 27.67
    const r = row({
      totalCad: 27.67,
      byPeriod: SAMPLE_PERIOD,
      deliveryCad: 10,
      regulatoryCad: 2,
      oerCad: -3,
      hstCad: 1.17,
      fixedChargeCad: 4,
    });
    const lines = lineValues(r);
    const sum = LINE_KEYS.reduce((s, k) => s + lines[k], 0);
    expect(sum).toBeCloseTo(r.totalCad, 10);
  });

  it("true-ups when billed share rose (estimated → billed)", () => {
    const issuedLines: LineValues = {
      ...zeroLines(),
      off: 5,
      mid: 4.5,
      on: 4,
      delivery: 10,
      regulatory: 2,
      oer: -3,
      hst: 1.17,
    };
    const issued = {
      number: "CP-2026-001",
      lines: issuedLines,
      totalCents: 2367,
      billedShare: 0.5,
    };
    const nowLines = { ...issuedLines, delivery: 11, hst: 1.3 };
    const nowTotal = LINE_KEYS.reduce((s, k) => s + nowLines[k], 0);
    const adj = trueUp(issued, [], {
      lines: nowLines,
      totalCad: nowTotal,
      billedShare: 1,
    });
    expect(adj).not.toBeNull();
    expect(adj?.reason).toBe("estimated_to_billed");
    expect(adj?.cents).toBe(Math.round(nowTotal * 100) - 2367);
    expect(adj?.lines.reduce((s, l) => s + l.cents, 0)).toBe(adj?.cents);
  });

  it("true-ups with reason 'changed' when billed share did not rise", () => {
    const issued = {
      number: "CP-2026-001",
      lines: { ...zeroLines(), off: 5, delivery: 10, hst: 1 },
      totalCents: 1600,
      billedShare: 1,
    };
    const now = {
      lines: { ...zeroLines(), off: 5, delivery: 11, hst: 1 },
      totalCad: 17,
      billedShare: 1,
    };
    const adj = trueUp(issued, [], now);
    expect(adj?.reason).toBe("changed");
    expect(adj?.cents).toBe(100);
  });

  it("returns null when settled to the cent (including prior adjustments)", () => {
    const issued = {
      number: "CP-2026-001",
      lines: { ...zeroLines(), off: 10 },
      totalCents: 1000,
      billedShare: 0.5,
    };
    const carried = [
      {
        exact: { ...zeroLines(), off: 1 },
        cents: 100,
        billedShare: 1,
      },
    ];
    expect(
      trueUp(issued, carried, {
        lines: { ...zeroLines(), off: 11 },
        totalCad: 11,
        billedShare: 1,
      }),
    ).toBeNull();
    // A later change after the bill was already settled is "changed", not "estimated → billed".
    const later = trueUp(issued, carried, {
      lines: { ...zeroLines(), off: 11.5 },
      totalCad: 11.5,
      billedShare: 1,
    });
    expect(later?.reason).toBe("changed");
    expect(later?.cents).toBe(50);
    expect(later?.exact.off).toBeCloseTo(0.5, 10);
    expect(later?.billedShare).toBe(1);
  });

  it("assigns the next sequence per prefix and year (voided included)", () => {
    expect(statementNumber("CP", 2026, 1)).toBe("CP-2026-001");
    expect(nextSequence(["CP-2026-001", "CP-2026-003", "CP-2025-099"], "CP", 2026)).toBe(4);
    expect(nextSequence([], "CP", 2027)).toBe(1);
  });
});

describe("periods", () => {
  it("names the last complete month and its range", () => {
    expect(lastCompleteMonth("2026-12-17")).toBe("2026-11");
    expect(monthRange("2026-11")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(daysIn(monthRange("2026-02"))).toBe(28);
  });

  it("builds previous / last-year ranges and detects overlap", () => {
    const r = monthRange("2026-11");
    expect(previousRange("month", r)).toEqual(monthRange("2026-10"));
    expect(lastYearRange(r)).toEqual({ from: "2025-11-01", to: "2025-11-30" });
    const bills = [
      { from: "2026-09-03", to: "2026-10-02" },
      { from: "2026-10-03", to: "2026-11-02" },
    ];
    expect(previousRange("bill", bills[1] as { from: string; to: string }, bills)).toEqual(
      bills[0],
    );
    expect(previousRange("custom", { from: "2026-11-10", to: "2026-11-19" })).toEqual({
      from: "2026-10-31",
      to: "2026-11-09",
    });
    expect(
      overlaps({ from: "2026-11-01", to: "2026-11-30" }, { from: "2026-11-15", to: "2026-12-01" }),
    ).toBe(true);
    expect(
      overlaps({ from: "2026-11-01", to: "2026-11-30" }, { from: "2026-12-01", to: "2026-12-31" }),
    ).toBe(false);
  });

  it("labels periods and lists 13 months ending with the statement month", () => {
    expect(periodLabel("month", monthRange("2026-11"))).toBe("November 2026");
    expect(periodLabel("bill", { from: "2026-11-03", to: "2026-12-02" })).toBe(
      "Bill period Nov 3 – Dec 2, 2026",
    );
    expect(fmtDate("2026-12-02")).toBe("Dec 2, 2026");
    expect(monthsEnding("2026-11")).toHaveLength(13);
    expect(monthsEnding("2026-11")[0]).toBe("2025-11");
    expect(monthsEnding("2026-11")[12]).toBe("2026-11");
  });
});

describe("buildStatementDoc", () => {
  const fixed: FixedChargeChoice = { mode: "not_included", percent: null };

  function input(over: Partial<StatementInput> = {}): StatementInput {
    // 5+4.5+4 + 10 + 2 − 3 + 1.17 + 0 = 23.67
    const figures = row({
      totalCad: 23.67,
      byPeriod: SAMPLE_PERIOD,
      deliveryCad: 10,
      regulatoryCad: 2,
      oerCad: -3,
      hstCad: 1.17,
      fixedChargeCad: null,
    });
    return {
      status: "draft",
      number: "CP-2026-001",
      issueDate: "2026-12-17",
      dueDate: "2026-12-31",
      kind: "month",
      period: monthRange("2026-11"),
      issuer: { name: "Sample Landlord", address: "1 Main St", contact: "landlord@example.test" },
      tenant: { name: "Sample Tenant", unit: "Coach house", address: "1 Main St" },
      basis:
        "Coach-house share of the household's Hydro One bills, measured by the in-house energy monitor, per our lease",
      payment: "E-transfer to landlord@example.test",
      hst: { mode: "pass_through", number: null },
      fixedCharge: fixed,
      figures,
      monthly: [
        { month: "2026-10", kwh: 90, estimated: false },
        { month: "2026-11", kwh: 100, estimated: false },
      ],
      daily: [
        { date: "2026-11-01", kwh: 3.2, estimated: false },
        { date: "2026-11-02", kwh: null, estimated: false },
      ],
      previous: { from: "2026-10-01", to: "2026-10-31", kwh: 90 },
      lastYear: { from: "2025-11-01", to: "2025-11-30", kwh: 95 },
      bills: [
        {
          from: "2026-11-01",
          to: "2026-11-30",
          accountTotalCad: 200,
          chargedCad: 23.67,
        },
      ],
      unbilledCad: 0,
      clampName: "Coach house",
      gapEstimation: false,
      adjustments: [],
      ...over,
    };
  }

  it("reconciles allocated lines to the coach totalCad (to the cent)", () => {
    const doc = buildStatementDoc(input());
    expect(doc.chargesCents).toBe(Math.round(23.67 * 100));
    expect(doc.lines.reduce((s, l) => s + l.cents, 0)).toBe(doc.chargesCents);
    expect(doc.totalCents).toBe(doc.chargesCents);
    expect(doc.figures.totalCad).toBe(23.67);
    expect(doc.issuer.name).toBe("Sample Landlord");
    expect(doc.tenant.name).toBe("Sample Tenant");
    expect(doc.footer).toContain("Sample Landlord");
    expect(doc.footer).toContain("not a bill from Hydro One");
  });

  it("adds true-up adjustments into the amount due", () => {
    const adj = trueUp(
      {
        number: "CP-2026-001",
        lines: lineValues(
          row({
            totalCad: 18,
            byPeriod: SAMPLE_PERIOD,
            deliveryCad: 8.33,
            regulatoryCad: 2,
            oerCad: -3,
            hstCad: 1.17,
          }),
        ),
        totalCents: 1800,
        billedShare: 0.5,
      },
      [],
      {
        lines: lineValues(
          row({
            totalCad: 23.67,
            byPeriod: SAMPLE_PERIOD,
            deliveryCad: 10,
            regulatoryCad: 2,
            oerCad: -3,
            hstCad: 1.17,
          }),
        ),
        totalCad: 23.67,
        billedShare: 1,
      },
    );
    expect(adj).not.toBeNull();
    if (!adj) throw new Error("expected adjustment");
    const doc = buildStatementDoc(input({ adjustments: [adj] }));
    expect(doc.adjustments).toHaveLength(1);
    expect(doc.adjustments[0]?.title).toContain("estimated, now billed");
    expect(doc.totalCents).toBe(doc.chargesCents + adj.cents);
  });

  it("labels HST as charged when the landlord is registered", () => {
    const doc = buildStatementDoc(input({ hst: { mode: "charged", number: "123456789RT0001" } }));
    const hst = doc.lines.find((l) => l.key === "hst");
    expect(hst?.label).toContain("HST");
    expect(hst?.label).toContain("123456789RT0001");
    expect(doc.hstNote).toBeNull();
  });

  it("keeps each adjustment's exact figures and line keys in the snapshot", () => {
    const exact = { ...zeroLines(), delivery: 1.234, hst: 0.16 };
    const doc = buildStatementDoc(
      input({
        adjustments: [
          {
            number: "CP-2026-001",
            reason: "changed",
            exact,
            lines: [
              { key: "delivery", cents: 123 },
              { key: "hst", cents: 16 },
            ],
            cents: 139,
            billedShare: 1,
          },
        ],
      }),
    );
    const a = doc.adjustments[0];
    expect(a?.reason).toBe("changed");
    expect(a?.exact).toEqual(exact);
    expect(a?.lines.map((l) => l.key)).toEqual(["delivery", "hst"]);
    expect(a?.title).toContain("rates or data changed");
    expect(JSON.parse(JSON.stringify(doc)).adjustments[0].exact.delivery).toBe(1.234);
  });

  it("words the glance lines, with — and signed changes", () => {
    const doc = buildStatementDoc(
      input({
        previous: { from: "2026-10-01", to: "2026-10-31", kwh: 125 },
        lastYear: { from: "2025-11-01", to: "2025-11-30", kwh: null },
      }),
    );
    const [use, avg, prev, ly] = glanceLines(doc);
    expect(use).toBe("Use: 100.0 kWh over 30 days");
    expect(avg).toBe("Average: 3.33 kWh/day");
    expect(prev).toContain("Oct 1 – Oct 31, 2026");
    expect(prev).toContain("125.0 kWh (−20 %)");
    expect(ly).toBe("Same period last year: —");
    const up = glanceLines(buildStatementDoc(input()));
    expect(up[2]).toContain("(+11 %)");
  });

  it("lists bills with the dates covered, the bill total, the amount charged and the rest", () => {
    const doc = buildStatementDoc(
      input({
        unbilledCad: 4.5,
        bills: [
          { from: "2026-10-15", to: "2026-11-05", accountTotalCad: 200, chargedCad: 5 },
          { from: "2026-11-06", to: "2026-11-20", accountTotalCad: 150, chargedCad: 14.17 },
        ],
      }),
    );
    expect(billRows(doc)).toEqual([
      ["Oct 15 – Nov 5, 2026", "Nov 1–5, 5 of 22 days", "$200.00", "$5.00"],
      ["Nov 6 – Nov 20, 2026", "All 15 days", "$150.00", "$14.17"],
      ["Not on a Hydro One bill yet (estimated *)", "Nov 21–30, 10 days", "—", "$4.50"],
    ]);
    expect(doc.bills[0]).toMatchObject({ coveredDays: 5, billDays: 22 });
    expect(BILL_COLUMNS).toEqual([
      "Bill period",
      "Dates covered",
      "Bill total",
      "Charged on this statement",
    ]);
    const none = buildStatementDoc(
      input({
        bills: [{ from: "2026-11-01", to: "2026-11-30", accountTotalCad: null, chargedCad: 1 }],
      }),
    );
    expect(billRows(none)).toEqual([["Nov 1 – Nov 30, 2026", "All 30 days", "—", "$1.00"]]);
    const gaps = buildStatementDoc(
      input({
        unbilledCad: 1,
        bills: [{ from: "2026-11-10", to: "2026-11-20", accountTotalCad: 100, chargedCad: 1 }],
      }),
    );
    expect(gaps.unbilledCovered).toBe("19 days");
    expect(gaps.bills[0]?.covered).toBe("All 11 days");
  });

  it("labels the pass-through HST line as recovered at cost, with its rate in the detail", () => {
    const doc = buildStatementDoc(input());
    const hst = doc.lines.find((l) => l.key === "hst");
    expect(hst?.label).toBe("HST paid to Hydro One on this usage (recovered at cost)");
    expect(hst?.detail).toBe("4.6 % of $25.50 before the rebate");
    expect(doc.lines.reduce((s, l) => s + l.cents, 0)).toBe(doc.totalCents);
    expect(doc.hstNote).toContain("no HST of their own");
  });

  it("keeps an address's lines, dropping blank lines and stray spaces", () => {
    expect(addressLines("1 Sample St\r\n\n  Sampletown ON A1A 1A1  \n")).toEqual([
      "1 Sample St",
      "Sampletown ON A1A 1A1",
    ]);
    expect(addressLines("")).toEqual([]);
  });

  it("gives the 13 months initials, the year once each side of the boundary, and partials", () => {
    const months = monthsEnding("2026-11");
    const doc = buildStatementDoc(
      input({
        monthly: months.map((month, i) => ({
          month,
          kwh: i === 0 ? null : 100,
          estimated: false,
          partial: i === 1,
        })),
      }),
    );
    expect(doc.monthly.map((m) => m.short)).toEqual([
      "N",
      "D '25",
      "J '26",
      "F",
      "M",
      "A",
      "M",
      "J",
      "J",
      "A",
      "S",
      "O",
      "N",
    ]);
    expect(doc.monthly.every((m) => m.short.length <= 5)).toBe(true);
    expect(doc.monthly[1]).toMatchObject({ label: "Dec 2025", partial: true });
    expect(doc.monthly[2]?.partial).toBe(false);
    expect(monthInitials(["2026-01", "2026-02"])).toEqual(["J", "F"]);
  });

  it("words date ranges compactly", () => {
    expect(shortRange("2026-11-01", "2026-11-05")).toBe("Nov 1–5");
    expect(shortRange("2026-10-28", "2026-11-05")).toBe("Oct 28 – Nov 5");
    expect(shortRange("2026-03-01", "2026-03-01")).toBe("Mar 1");
    expect(shortRange("2026-12-30", "2027-01-02")).toBe("Dec 30, 2026 – Jan 2, 2027");
  });

  it("marks estimated cost and kWh with footnotes and explains them", () => {
    const doc = buildStatementDoc(
      input({
        gapEstimation: true,
        figures: row({
          totalCad: 23.67,
          byPeriod: SAMPLE_PERIOD,
          billedShare: 0.4,
          costProvenance: "estimated",
          kwhBySource: { measured: 90, meter: 6, pattern: 4 },
          methods: ["Bill 2026-11-01", "Table R1 from 2026-05-01"],
        }),
      }),
    );
    const off = doc.lines.find((l) => l.key === "off");
    expect(off?.marks).toEqual(["*", "†"]);
    expect(off?.detail).toBe("50.0 kWh × 10.00 ¢/kWh");
    expect(doc.footnotes[0]).toContain("60 %");
    expect(doc.footnotes[1]).toContain("10.0 kWh estimated");
    expect(doc.method.join(" ")).toContain("10.0 kWh (10.0 %)");
    expect(doc.method.join(" ")).toContain("Table R1 from 2026-05-01");
    expect(doc.method.join(" ")).toContain("40 % of the kWh are priced from Hydro One bills");
  });

  it("says when gaps aren't charged and when nothing was estimated", () => {
    const gaps = buildStatementDoc(
      input({ figures: { ...row({ totalCad: 23.67, byPeriod: SAMPLE_PERIOD }), coverage: 0.8 } }),
    );
    expect(gaps.method.join(" ")).toContain("gap estimation is off");
    expect(buildStatementDoc(input()).method.join(" ")).toContain("No hours were estimated");
    expect(buildStatementDoc(input()).method.join(" ")).toContain(
      "fixed monthly charge isn't shared",
    );
  });

  it("labels the fixed-charge share per mode and leaves it out when not charged", () => {
    const withFixed = (fixedCharge: FixedChargeChoice) =>
      buildStatementDoc(
        input({
          fixedCharge,
          figures: row({ totalCad: 33.67, byPeriod: SAMPLE_PERIOD, fixedChargeCad: 10 }),
        }),
      ).lines.find((l) => l.key === "fixed");
    expect(withFixed({ mode: "kwh_share" })?.label).toContain("25.0 % of kWh");
    expect(withFixed({ mode: "half" })?.label).toContain("half");
    expect(withFixed({ mode: "fixed_percent", percent: 30 })?.label).toContain("30 %");
    expect(withFixed({ mode: "kwh_share" })?.cents).toBe(1000);
    expect(withFixed({ mode: "not_included" })).toBeUndefined();
  });

  it("falls back to neutral names until the settings are filled in", () => {
    const doc = buildStatementDoc(
      input({
        issuer: { name: null, address: "", contact: "" },
        tenant: { name: "  ", unit: "", address: "" },
      }),
    );
    expect(doc.issuer.name).toBe("the landlord");
    expect(doc.tenant.name).toBe("the tenant");
  });

  it("formats cents with a true minus sign and an explicit plus", () => {
    expect(fmtCents(-123456)).toBe("−$1,234.56");
    expect(fmtSignedCents(250)).toBe("+$2.50");
    expect(fmtSignedCents(-5)).toBe("−$0.05");
  });
});
