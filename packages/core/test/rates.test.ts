import { describe, expect, it } from "vitest";
import {
  convertUnit,
  DELIVERY_RATE_SEEDS,
  type DeliveryRateRow,
  endFromRule,
  hasRateChanges,
  type LocatedDocument,
  parseRateDate,
  parseWithTemplate,
  planRateChanges,
  RATE_SOURCE_SEEDS,
  type RateTemplate,
  readNumber,
  type StoredPriceRow,
  templateProblems,
} from "../src/index.ts";

// Synthetic tables: every number here is made up for the tests.
const TOU_TABLE = [
  ["Period", "Hours", "Prices (¢/kWh)"],
  ["Off-Peak", "nights", "8.0"],
  ["Mid-Peak", "shoulders", "12.0"],
  ["On-Peak", "peaks", "16.0"],
];

const touTemplate = (over: Partial<RateTemplate> = {}): RateTemplate => ({
  schema: 1,
  target: "rpp",
  sourceType: "html-table",
  effectiveFrom: { pattern: "prices for ([A-Za-z]+ \\d{1,2}, \\d{4})", format: "MMMM d, yyyy" },
  effectiveTo: { rule: "months", months: 12 },
  blocks: [
    {
      locator: { selector: "table" },
      records: [
        {
          key: "tou",
          fields: {
            off: {
              value: { row: "^Off", column: "Prices", unit: "cents_per_kwh" },
              range: [1, 40],
            },
            mid: {
              value: { row: "^Mid", column: "Prices", unit: "cents_per_kwh" },
              range: [1, 50],
            },
            on: { value: { row: "^On", column: "Prices", unit: "cents_per_kwh" }, range: [5, 60] },
          },
        },
      ],
    },
  ],
  ...over,
});

const doc = (
  cells: string[][],
  pageText = "The prices for November 1, 2030 are below.",
  text = "",
): LocatedDocument => ({
  pageText,
  blocks: [{ cells, text }],
});

describe("readNumber", () => {
  it("reads the first number and ignores footnote marks", () => {
    expect(readNumber("$42.20 1 6", "dollars_per_month")).toEqual({ value: 42.2 });
    expect(readNumber("-0.55¢ 5", "cents_per_kwh")).toEqual({ value: -0.55 });
    expect(readNumber("−1.5", "cents_per_kwh")).toEqual({ value: -1.5 });
    expect(readNumber("$ -2", "dollars_per_month")).toEqual({ value: -2 });
    expect(readNumber("1,234.5", "factor")).toEqual({ value: 1234.5 });
    expect(readNumber("1.057 7", "factor")).toEqual({ value: 1.057 });
  });
  it("treats N/A and dashes as absent, also with footnote marks", () => {
    expect(readNumber("N/A", "cents_per_kwh")).toEqual({ absent: true });
    expect(readNumber("- 5", "cents_per_kwh")).toEqual({ absent: true });
    expect(readNumber("none", "cents_per_kwh", ["none"])).toEqual({ absent: true });
  });
  it("refuses text without a number and a symbol that contradicts the unit", () => {
    expect(readNumber("call us", "cents_per_kwh")).toHaveProperty("problem");
    expect(readNumber("$9.10", "cents_per_kwh")).toMatchObject({
      problem: expect.stringMatching(/dollars/),
    });
    expect(readNumber("9.1¢", "dollars_per_kwh")).toMatchObject({
      problem: expect.stringMatching(/cents/),
    });
  });
});

describe("units and dates", () => {
  it("converts within a dimension and refuses across", () => {
    expect(convertUnit(0.091, "dollars_per_kwh", "cents_per_kwh")).toBe(9.1);
    expect(convertUnit(25, "cents_per_month", "dollars_per_month")).toBe(0.25);
    expect(convertUnit(1.05, "factor", "factor")).toBe(1.05);
    expect(() => convertUnit(1, "cents_per_kwh", "dollars_per_month")).toThrow(
      /per month|\$\/month/,
    );
  });
  it("parses every supported format and rejects impossible dates", () => {
    expect(parseRateDate("November 1, 2030", "MMMM d, yyyy")).toBe("2030-11-01");
    expect(parseRateDate("Nov. 1 2030", "MMM d, yyyy")).toBe("2030-11-01");
    expect(parseRateDate("1 May 2031", "d MMMM yyyy")).toBe("2031-05-01");
    expect(parseRateDate("2031-05-01", "yyyy-MM-dd")).toBe("2031-05-01");
    expect(parseRateDate("February 30, 2031", "MMMM d, yyyy")).toBeNull();
    expect(parseRateDate("Smarch 1, 2031", "MMMM d, yyyy")).toBeNull();
    expect(parseRateDate("2031/05/01", "yyyy-MM-dd")).toBeNull();
    expect(parseRateDate("May 1st 2031", "d MMMM yyyy")).toBeNull();
    expect(parseRateDate("1 2031", "MMMM d, yyyy")).toBeNull();
  });
  it("ends rows by rule", () => {
    expect(endFromRule({ rule: "open" }, "2030-11-01")).toBeNull();
    expect(endFromRule({ rule: "inherit" }, "2030-11-01")).toBe("inherit");
    expect(endFromRule({ rule: "months", months: 12 }, "2030-11-01")).toBe("2031-10-31");
    expect(endFromRule({ rule: "months", months: 6 }, "2031-01-31")).toBe("2031-07-30");
  });
});

describe("templateProblems", () => {
  it("accepts the seed templates", () => {
    for (const s of RATE_SOURCE_SEEDS) expect(templateProblems(s.template)).toEqual([]);
  });
  it("names incomplete, duplicate and mismatched mappings", () => {
    const t = touTemplate();
    const block = t.blocks[0];
    if (!block?.records[0]) throw new Error("fixture");
    const fields = block.records[0].fields;
    const p = templateProblems({
      ...t,
      effectiveFrom: undefined,
      blocks: [
        {
          locator: { start: "x" },
          records: [
            { key: "tou", fields: { off: fields.off as never, mid: { range: [1, 2] } } },
            { key: "tou", fields: { off: fields.off as never } },
            { key: "xyz", fields: {} },
          ],
        },
      ],
    });
    const all = p.join("\n");
    expect(all).toMatch(/no effective date rule/);
    expect(all).toMatch(/start\/end locate PDF text/);
    expect(all).toMatch(/give either "value" or "sum"/);
    expect(all).toMatch(/off is mapped twice/);
    expect(all).toMatch(/needs exactly these periods/);
    expect(all).toMatch(/the key must be one of/);
  });
  it("checks delivery rows, pdf blocks, optional parts and ranges", () => {
    const p = templateProblems({
      schema: 1,
      target: "delivery",
      sourceType: "pdf-text",
      effectiveFrom: { pattern: "(x)", format: "yyyy-MM-dd" },
      effectiveTo: { rule: "open" },
      carryOver: ["drpCapMonthly"],
      blocks: [
        {
          locator: {},
          records: [
            {
              key: "ZZ",
              fields: {
                drpCapMonthly: {
                  value: { pattern: "(1)", unit: "dollars_per_month" },
                  range: [0, 1],
                },
                bogus: { value: { pattern: "(1)", unit: "factor" }, range: [0, 1] },
                lossFactor: {
                  value: { pattern: "(1)", unit: "factor", optional: true },
                  range: [2, 1],
                },
                smeMonthly: {
                  value: { row: "a", column: "b", unit: "dollars_per_month" },
                  range: [0, 1],
                },
              },
            },
          ],
        },
      ],
    });
    const all = p.join("\n");
    expect(all).toMatch(/pdf-text blocks need a start pattern/);
    expect(all).toMatch(/the key must be one of UR, R1, R2/);
    expect(all).toMatch(/unknown field bogus/);
    expect(all).toMatch(/both mapped and carried over/);
    expect(all).toMatch(/map or carry over/);
    expect(all).toMatch(/"optional" is only for parts of a sum/);
    expect(all).toMatch(/the range is backwards/);
    expect(all).toMatch(/pdf-text values need a pattern/);
  });
});

describe("parseWithTemplate", () => {
  it("parses a complete table into a row", () => {
    const r = parseWithTemplate(touTemplate(), doc(TOU_TABLE));
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      {
        target: "rpp",
        plan: "tou",
        effectiveFrom: "2030-11-01",
        prices: { off: 8, mid: 12, on: 16 },
      },
    ]);
    expect(r.checks.every((c) => c.ok)).toBe(true);
  });

  it("gives no rows when any value fails (never a partial parse)", () => {
    const changed = TOU_TABLE.map((row) =>
      row[0] === "On-Peak" ? ["On-Peak", "peaks", "99"] : row,
    );
    const r = parseWithTemplate(touTemplate(), doc(changed));
    expect(r.ok).toBe(false);
    expect(r.rows).toEqual([]);
    expect(r.checks.find((c) => c.field === "on")?.problem).toMatch(/outside 5–60/);
  });

  it("reports missing and ambiguous rows and columns", () => {
    const noOn = TOU_TABLE.filter((row) => row[0] !== "On-Peak");
    expect(
      parseWithTemplate(touTemplate(), doc(noOn)).checks.find((c) => c.field === "on")?.problem,
    ).toMatch(/no row matches/);
    const twoCols = TOU_TABLE.map((row) => [...row, row[2] as string]);
    expect(parseWithTemplate(touTemplate(), doc(twoCols)).checks[0]?.problem).toMatch(
      /2 columns match/,
    );
    const twoRows = [...TOU_TABLE, ["Off-Peak again", "", "1"]];
    expect(parseWithTemplate(touTemplate(), doc(twoRows)).checks[0]?.problem).toMatch(
      /2 rows match/,
    );
    const noCol = TOU_TABLE.map((row) => row.slice(0, 2));
    expect(parseWithTemplate(touTemplate(), doc(noCol)).checks[0]?.problem).toMatch(
      /no column matches/,
    );
    const short = [
      TOU_TABLE[0] as string[],
      ["Off-Peak"],
      ["Mid-Peak", "", "1"],
      ["On-Peak", "", "9"],
    ];
    expect(parseWithTemplate(touTemplate(), doc(short)).checks[0]?.problem).toMatch(
      /no cell in that column/,
    );
  });

  it("reports a missing block, a missing date and an absent single value", () => {
    expect(parseWithTemplate(touTemplate(), { pageText: "", blocks: [] }).errors[0]).toMatch(
      /not found/,
    );
    expect(
      parseWithTemplate(touTemplate(), {
        pageText: "",
        blocks: [{ text: "", error: "no table matches table" }],
      }).errors[0],
    ).toMatch(/no table matches/);
    expect(parseWithTemplate(touTemplate(), doc(TOU_TABLE, "no date here")).errors[0]).toMatch(
      /no effective date matching/,
    );
    expect(
      parseWithTemplate(touTemplate(), doc(TOU_TABLE, "prices for Smarch 1, 2030")).errors[0],
    ).toMatch(/isn't a date/);
    const na = TOU_TABLE.map((row) => (row[0] === "Mid-Peak" ? ["Mid-Peak", "", "N/A"] : row));
    expect(parseWithTemplate(touTemplate(), doc(na)).checks[1]?.problem).toMatch(
      /no value on the page/,
    );
    const words = TOU_TABLE.map((row) => (row[0] === "Mid-Peak" ? ["Mid-Peak", "", "soon"] : row));
    expect(parseWithTemplate(touTemplate(), doc(words)).checks[1]?.problem).toMatch(/no number/);
    expect(
      parseWithTemplate(touTemplate(), {
        pageText: "prices for May 1, 2030",
        blocks: [{ text: "" }],
      }).checks[0]?.problem,
    ).toBe("no table");
  });

  it("refuses a template with problems before reading the page", () => {
    const r = parseWithTemplate(touTemplate({ effectiveFrom: undefined }), doc(TOU_TABLE));
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/no effective date rule/);
  });

  it("refuses a value whose unit can't fill the field", () => {
    const t = touTemplate();
    const rec = t.blocks[0]?.records[0];
    if (!rec) throw new Error("fixture");
    rec.fields.on = {
      value: { row: "^On", column: "Prices", unit: "dollars_per_month" },
      range: [5, 60],
    };
    expect(parseWithTemplate(t, doc(TOU_TABLE)).checks[2]?.problem).toMatch(/can't fill a field/);
  });

  // Synthetic delivery tables shaped like a utility rates page (fields as rows, classes as columns).
  const DELIVERY = [
    ["", "Urban", "Medium", "Low"],
    ["Monthly service charge", "$40.00 1", "$70.00", "$80.00"],
    ["Smart metering entity charge", "$0.40", "$0.40", "$0.40"],
    ["Credit adjustment", "-0.50¢", "-0.50¢", "-"],
    ["Distribution volume charge", "N/A", "N/A", "0.60¢"],
    ["Transmission connection charge", "1.00¢", "0.90¢", "0.80¢"],
    ["Transmission network charge", "1.40¢", "1.30¢", "1.20¢"],
    ["Line loss adjustment factor", "1.050", "1.070", "1.100"],
  ];
  const REGULATORY = [
    ["", "Urban", "Medium", "Low"],
    ["Standard supply admin charge", "$0.25", "$0.25", "$0.25"],
    ["Rural or remote rate protection charge", "0.05¢", "0.05¢", "0.05¢"],
    ["Wholesale market service rate", "0.40¢", "0.40¢", "0.40¢"],
  ];
  const hydro = RATE_SOURCE_SEEDS[1]?.template as RateTemplate;
  const withColumns = (t: RateTemplate): RateTemplate =>
    JSON.parse(
      JSON.stringify(t)
        .replaceAll("^Urban density year-round", "^Urban")
        .replaceAll("^Medium density year-round", "^Medium")
        .replaceAll("^Low density year-round", "^Low"),
    );
  const deliveryDoc = (delivery = DELIVERY, date2 = "July 1, 2030"): LocatedDocument => ({
    pageText: "",
    blocks: [
      {
        cells: delivery,
        text: "Residential (year-round) delivery rates Effective date: July 1, 2030",
      },
      {
        cells: REGULATORY,
        text: `Residential (year-round) regulatory charges Effective date: ${date2}`,
      },
    ],
  });

  it("merges a class over two tables, sums adjustments and skips an optional row", () => {
    const r = parseWithTemplate(withColumns(hydro), deliveryDoc());
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    const ur = r.rows.find((x) => x.target === "delivery" && x.rateClass === "UR");
    expect(ur).toMatchObject({
      effectiveFrom: "2030-07-01",
      values: {
        serviceChargeMonthly: 40,
        distributionCentsPerKwh: -0.5,
        lossFactor: 1.05,
        wmsCentsPerKwh: 0.4,
      },
      carryOver: ["drpCapMonthly"],
    });
    const r2 = r.rows.find((x) => x.target === "delivery" && x.rateClass === "R2");
    expect(r2).toMatchObject({ values: { distributionCentsPerKwh: 0.6 } });
    expect(r.checks.find((c) => c.key === "UR" && c.field === "distributionCentsPerKwh")?.raw).toBe(
      "-0.50¢ + (not on the page) + N/A",
    );
  });

  it("refuses blocks of one class with different dates, and a sum with nothing in it", () => {
    expect(
      parseWithTemplate(withColumns(hydro), deliveryDoc(DELIVERY, "August 1, 2030")).errors[0],
    ).toMatch(/effective 2030-08-01, an earlier block 2030-07-01/);
    const empty = DELIVERY.map((row) =>
      row[0] === "Distribution volume charge" ? [row[0], "N/A", "N/A", "-"] : row,
    );
    expect(
      parseWithTemplate(withColumns(hydro), deliveryDoc(empty)).checks.find(
        (c) => c.key === "R2" && c.field === "distributionCentsPerKwh",
      )?.problem,
    ).toMatch(/none of the summed cells/);
  });

  it("reads PDF text with patterns", () => {
    const t: RateTemplate = {
      schema: 1,
      target: "rpp",
      sourceType: "pdf-text",
      effectiveTo: { rule: "open" },
      blocks: [
        {
          locator: { start: "Tiered prices" },
          effectiveFrom: { pattern: "effective (\\d{4}-\\d{2}-\\d{2})", format: "yyyy-MM-dd" },
          records: [
            {
              key: "tiered",
              fields: {
                tier1: {
                  value: { pattern: "Tier 1\\s+([\\d.]+)", unit: "cents_per_kwh" },
                  range: [1, 40],
                },
                tier2: {
                  value: { pattern: "Tier 2\\s+([\\d.]+)", unit: "cents_per_kwh" },
                  range: [1, 40],
                },
              },
            },
          ],
        },
      ],
    };
    const ok = parseWithTemplate(t, {
      pageText: "",
      blocks: [{ text: "Tiered prices effective 2030-11-01 Tier 1 10.5 Tier 2 12.5" }],
    });
    expect(ok.rows).toEqual([
      {
        target: "rpp",
        plan: "tiered",
        effectiveFrom: "2030-11-01",
        prices: { tier1: 10.5, tier2: 12.5 },
      },
    ]);
    const missing = parseWithTemplate(t, {
      pageText: "",
      blocks: [{ text: "effective 2030-11-01 Tier 1 10.5" }],
    });
    expect(missing.checks[1]?.problem).toMatch(/no text matches/);
  });
});

describe("planRateChanges", () => {
  const meta = { name: "Synthetic", url: "https://example.org/rates", checkedOn: "2030-12-01" };
  const stored: StoredPriceRow[] = [
    {
      id: 1,
      plan: "tou",
      effectiveFrom: "2029-11-01",
      effectiveTo: "2030-10-31",
      prices: { off: 7, mid: 11, on: 15 },
      verified: true,
      source: "seed",
    },
    {
      id: 2,
      plan: "tou",
      effectiveFrom: "2030-11-01",
      effectiveTo: "2031-10-31",
      prices: { off: 8, mid: 12, on: 16 },
      verified: true,
      source: "seed",
    },
  ];
  const tou = (from: string, prices: Record<string, number>) => ({
    target: "rpp" as const,
    plan: "tou" as const,
    effectiveFrom: from,
    prices,
  });
  const months12 = { rule: "months" as const, months: 12 };

  it("finds an identical row unchanged", () => {
    const p = planRateChanges(
      [{ rows: [tou("2030-11-01", { off: 8, mid: 12, on: 16 })], effectiveTo: months12, meta }],
      stored,
      [],
    );
    expect(p.changes.map((c) => c.kind)).toEqual(["unchanged"]);
    expect(hasRateChanges(p)).toBe(false);
    expect(p.nextRpp).toEqual(stored);
  });

  it("changes a row with the same start", () => {
    const p = planRateChanges(
      [{ rows: [tou("2030-11-01", { off: 8, mid: 12, on: 17 })], effectiveTo: months12, meta }],
      stored,
      [],
    );
    expect(p.changes).toMatchObject([
      { kind: "changed", key: "tou", fields: [{}, {}, { name: "on", before: 16, after: 17 }] },
    ]);
    expect(p.nextRpp[1]).toMatchObject({
      id: 2,
      prices: { on: 17 },
      source: "Synthetic, checked 2030-12-01",
    });
  });

  it("adds a new row, end-dates the one it replaces and stops before a later row", () => {
    const p = planRateChanges(
      [
        {
          rows: [tou("2030-05-01", { off: 7.5, mid: 11.5, on: 15.5 })],
          effectiveTo: months12,
          meta,
        },
      ],
      stored,
      [],
    );
    expect(p.changes.map((c) => [c.kind, c.effectiveFrom, c.effectiveTo])).toEqual([
      ["end-dated", "2029-11-01", "2030-04-30"],
      ["new", "2030-05-01", "2030-10-31"],
    ]);
    expect(p.nextRpp.map((r) => [r.id, r.effectiveFrom, r.effectiveTo])).toEqual([
      [1, "2029-11-01", "2030-04-30"],
      [null, "2030-05-01", "2030-10-31"],
      [2, "2030-11-01", "2031-10-31"],
    ]);
  });

  it("treats a restatement of the row in effect as unchanged", () => {
    const p = planRateChanges(
      [{ rows: [tou("2031-05-01", { off: 8, mid: 12, on: 16 })], effectiveTo: months12, meta }],
      stored,
      [],
    );
    expect(p.changes).toMatchObject([{ kind: "unchanged", effectiveFrom: "2030-11-01" }]);
  });

  it("handles a later start with an open end and an inherited end", () => {
    const open = planRateChanges(
      [
        {
          rows: [tou("2032-01-01", { off: 9, mid: 13, on: 17 })],
          effectiveTo: { rule: "open" },
          meta,
        },
      ],
      stored,
      [],
    );
    expect(open.changes).toMatchObject([{ kind: "new", effectiveTo: null }]);
    const inherit = planRateChanges(
      [
        {
          rows: [tou("2031-05-01", { off: 9, mid: 13, on: 17 })],
          effectiveTo: { rule: "inherit" },
          meta,
        },
      ],
      stored,
      [],
    );
    expect(inherit.changes.map((c) => [c.kind, c.effectiveTo])).toEqual([
      ["end-dated", "2031-04-30"],
      ["new", "2031-10-31"],
    ]);
  });

  // One stored R1 row for the whole of 2026 (the seed's January values).
  const seed: DeliveryRateRow = {
    ...(DELIVERY_RATE_SEEDS.find(
      (r) => r.rateClass === "R1" && r.effectiveFrom === "2026-01-01",
    ) as DeliveryRateRow),
    effectiveTo: "2026-12-31",
  };
  const values = {
    serviceChargeMonthly: seed.serviceChargeMonthly as number,
    distributionCentsPerKwh: seed.distributionCentsPerKwh as number,
    transmissionNetworkCentsPerKwh: seed.transmissionNetworkCentsPerKwh as number,
    transmissionConnectionCentsPerKwh: seed.transmissionConnectionCentsPerKwh as number,
    lossFactor: seed.lossFactor as number,
    wmsCentsPerKwh: seed.wmsCentsPerKwh as number,
    rrrpCentsPerKwh: seed.rrrpCentsPerKwh as number,
    smeMonthly: seed.smeMonthly as number,
    sssAdminMonthly: seed.sssAdminMonthly as number,
  };
  const r1 = (from: string, v = values) => ({
    target: "delivery" as const,
    rateClass: "R1" as const,
    effectiveFrom: from,
    values: v,
    carryOver: ["drpCapMonthly" as const],
  });

  it("delivery: a mid-year restatement is unchanged; a change splits the row and keeps carried values", () => {
    const same = planRateChanges(
      [{ rows: [r1("2026-07-01")], effectiveTo: { rule: "inherit" }, meta }],
      [],
      [seed],
    );
    expect(same.changes.map((c) => c.kind)).toEqual(["unchanged"]);
    const moved = planRateChanges(
      [
        {
          rows: [r1("2026-07-01", { ...values, distributionCentsPerKwh: -0.41 })],
          effectiveTo: { rule: "inherit" },
          meta,
        },
      ],
      [],
      [seed],
    );
    expect(moved.changes.map((c) => [c.kind, c.effectiveFrom, c.effectiveTo])).toEqual([
      ["end-dated", "2026-01-01", "2026-06-30"],
      ["new", "2026-07-01", "2026-12-31"],
    ]);
    const added = moved.nextDelivery.find((r) => r.effectiveFrom === "2026-07-01");
    expect(added).toMatchObject({
      distributionCentsPerKwh: -0.41,
      drpCapMonthly: seed.drpCapMonthly,
      verified: true,
      sourceUrl: meta.url,
    });
    expect(moved.changes[1]?.fields.find((f) => f.name === "drpCapMonthly")).toMatchObject({
      kept: true,
    });
  });

  it("delivery: same start changed or unchanged; nothing to carry from", () => {
    const changed = planRateChanges(
      [
        {
          rows: [r1("2026-01-01", { ...values, smeMonthly: 0.5 })],
          effectiveTo: { rule: "inherit" },
          meta,
        },
      ],
      [],
      [seed],
    );
    expect(changed.changes).toMatchObject([{ kind: "changed", effectiveTo: "2026-12-31" }]);
    expect(changed.nextDelivery[0]).toMatchObject({
      smeMonthly: 0.5,
      drpCapMonthly: seed.drpCapMonthly,
    });
    const unchanged = planRateChanges(
      [{ rows: [r1("2026-01-01")], effectiveTo: { rule: "inherit" }, meta }],
      [],
      [seed],
    );
    expect(unchanged.changes.map((c) => c.kind)).toEqual(["unchanged"]);
    const fresh = planRateChanges(
      [{ rows: [r1("2026-01-01")], effectiveTo: { rule: "open" }, meta }],
      [],
      [],
    );
    expect(fresh.nextDelivery[0]).toMatchObject({ drpCapMonthly: null, effectiveTo: null });
  });
});
