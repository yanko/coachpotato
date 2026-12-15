import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  applyLayer,
  type ExportInput,
  exportTables,
  planComparison,
  writeWorkbook,
} from "../src/index.ts";
import { dq, GOLDEN_OPTS, hours } from "./fixture-hours.ts";
import { round2 } from "./helpers.ts";

const input: ExportInput = {
  sensorName: "Efergy 000000",
  layer: "calibrated",
  from: "2025-12-15 00:00",
  to: "2026-12-10 11:00",
  hours: applyLayer(hours, "calibrated"),
  costOptions: GOLDEN_OPTS,
  issues: dq.issues.map((i) => ({
    kind: i.kind,
    start: i.start,
    end: i.end,
    hours: i.hours,
    kwhAffected: i.kwhAffected,
    excluded: i.excluded,
    detail: i.detail ?? null,
  })),
  overrides: [
    {
      id: 7,
      // Inside the gap, so the totals keep the goldens.
      from: "2026-03-09 12:00",
      to: "2026-03-09 13:00",
      op: "exclude",
      value: null,
      reason: "test",
      createdBy: "admin",
      createdAt: "2026-12-14T00:00:00Z",
    },
  ],
  generatedAt: "2026-12-14T12:00:00Z",
  appVersion: "test",
};

async function readBack() {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await writeWorkbook(exportTables(input))) as unknown as ArrayBuffer);
  return wb;
}

const col = (ws: ExcelJS.Worksheet, header: string) => {
  const headers = (ws.getRow(1).values as unknown[]).slice(1);
  return headers.indexOf(header) + 1;
};
const sumCol = (ws: ExcelJS.Worksheet, header: string, rows = ws.rowCount) => {
  const c = col(ws, header);
  let s = 0;
  for (let r = 2; r <= rows; r++) {
    const v = ws.getRow(r).getCell(c).value;
    if (typeof v === "number") s += v;
  }
  return s;
};

describe("Excel export", () => {
  // A full-year workbook: slow under coverage on a 2-vCPU runner.
  it("has the five sheets, frozen headers, filters and number formats; values, no formulas", {
    timeout: 20_000,
  }, async () => {
    const wb = await readBack();
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "Hourly",
      "Rates",
      "Monthly",
      "Plans",
      "Data Quality",
    ]);
    for (const ws of wb.worksheets) {
      expect(ws.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
      expect(ws.autoFilter).toBeTruthy();
      ws.eachRow((row) =>
        row.eachCell((cell) => expect(cell.type).not.toBe(ExcelJS.ValueType.Formula)),
      );
    }
    const h = wb.getWorksheet("Hourly") as ExcelJS.Worksheet;
    expect((h.getRow(1).values as unknown[]).slice(1)).toEqual([
      "DateTime",
      "kWh",
      "Summer",
      "Weekday",
      "Pricing",
      "Elect Cost/kWh",
      "Hourly Cost",
      "Quality",
      "Counted",
      "Override",
    ]);
    expect(h.getRow(2).getCell(1).numFmt).toBe("yyyy-mm-dd hh:mm");
    expect(h.getRow(2).getCell(2).numFmt).toBe("#,##0.00");
    // Device wall-clock time round-trips unchanged.
    expect((h.getRow(2).getCell(1).value as Date).toISOString()).toBe("2025-12-15T00:00:00.000Z");
  });

  it("Hourly totals equal the golden kWh and TOU cost; the override is shown", async () => {
    const wb = await readBack();
    const h = wb.getWorksheet("Hourly") as ExcelJS.Worksheet;
    expect(h.rowCount - 1).toBe(8652);
    const counted = col(h, "Counted");
    const kwh = col(h, "kWh");
    let countedKwh = 0;
    for (let r = 2; r <= h.rowCount; r++) {
      const row = h.getRow(r);
      if (row.getCell(counted).value === "Yes") countedKwh += row.getCell(kwh).value as number;
    }
    expect(round2(countedKwh)).toBe(9535.56);
    expect(round2(sumCol(h, "Hourly Cost"))).toBe(1091.65);
    // A Saturday in winter: weekend, so off-peak at 9.1 ¢.
    const sat = exportTables(input).hourly.find((x) => x.dateTime === "2026-01-03 18:00");
    expect(sat).toMatchObject({
      summer: false,
      weekday: false,
      pricing: "Off-Peak",
      costPerKwh: 0.091,
    });
    const gap = exportTables(input).hourly.find((x) => x.dateTime === "2026-03-10 00:00");
    expect(gap).toMatchObject({ kwh: null, counted: false, hourlyCost: null, quality: "gap" });
  });

  it("Monthly and Plans equal planComparison (the API's numbers) and the goldens", async () => {
    const wb = await readBack();
    const pc = planComparison(input.hours, GOLDEN_OPTS);
    const m = wb.getWorksheet("Monthly") as ExcelJS.Worksheet;
    expect(m.rowCount - 1).toBe(pc.months.length);
    expect(round2(sumCol(m, "TOU $"))).toBe(1091.65);
    expect(round2(sumCol(m, "ULO $"))).toBe(1269.59);
    expect(round2(sumCol(m, "Tiered $"))).toBe(1091.4);
    expect(round2(sumCol(m, "kWh"))).toBe(9535.56);
    const inc = col(m, "Incomplete");
    const incomplete: string[] = [];
    for (let r = 2; r <= m.rowCount; r++)
      if (m.getRow(r).getCell(inc).value === "Yes")
        incomplete.push(String(m.getRow(r).getCell(1).value));
    expect(incomplete).toEqual(["2025-12", "2026-03", "2026-08", "2026-12"]);

    const p = wb.getWorksheet("Plans") as ExcelJS.Worksheet;
    const tou = p.getRow(2);
    expect(tou.getCell(1).value).toBe("Time-of-use");
    expect(round2(tou.getCell(2).value as number)).toBe(1091.65);
    expect(round2(tou.getCell(3).value as number)).toBe(round2(pc.complete.tou / 100));
    expect(tou.getCell(6).value).toBe("Yes"); // TOU is cheapest
    expect(p.getRow(4).getCell(6).value).toBe("No");
  });

  it("Rates lists the price rows used; Data Quality lists issues, flags and overrides", async () => {
    const t = exportTables(input);
    expect(t.rates.filter((r) => r.plan === "tou").map((r) => r.centsPerKwh)).toEqual([
      9.1, 14.6, 18.9,
    ]);
    expect(t.rates.every((r) => r.effectiveFrom === "2026-11-01")).toBe(true);
    const hist = exportTables({ ...input, costOptions: { ...GOLDEN_OPTS, pricesAsOf: undefined } });
    expect(new Set(hist.rates.map((r) => r.effectiveFrom))).toEqual(
      new Set(["2025-11-01", "2026-11-01"]),
    );
    const wb = await readBack();
    const q = wb.getWorksheet("Data Quality") as ExcelJS.Worksheet;
    const classes = new Set<string>();
    for (let r = 2; r <= q.rowCount; r++) classes.add(String(q.getRow(r).getCell(1).value));
    expect(classes).toEqual(new Set(["issue", "flag", "override"]));
    expect(t.meta.find(([k]) => k === "Layer")?.[1]).toBe("calibrated");
  });

  it("filters to the range and marks overridden hours", () => {
    const adjusted = applyLayer(hours, "adjusted", {
      overrides: [
        { id: 3, from: "2026-01-05 10:00", to: "2026-01-05 11:00", op: "scale", value: 110 },
      ],
    });
    const t = exportTables({
      ...input,
      layer: "adjusted",
      hours: adjusted,
      from: "2026-01-05 00:00",
      to: "2026-01-05 23:00",
      overrides: [
        {
          ...input.overrides[0],
          id: 3,
          from: "2026-01-05 10:00",
          to: "2026-01-05 11:00",
          op: "scale",
          value: 110,
        } as ExportInput["overrides"][number],
      ],
    });
    expect(t.hourly).toHaveLength(24);
    expect(t.hourly[10]?.override).toBe("#3 scale 110: test");
    expect(t.hourly[9]?.override).toBe("");
    expect(t.comparison.months.map((m) => m.month)).toEqual(["2026-01"]);
    expect(t.issues).toEqual([]);
  });
});

describe("edge cases", () => {
  it("plan comparison of nothing has no months and no winner", () => {
    const pc = planComparison([], GOLDEN_OPTS);
    expect(pc.months).toEqual([]);
    expect(pc.cheapest).toBeNull();
    expect(pc.all.kwh).toBe(0);
  });

  it("unpriced hours (no price row in effect) give no winner and blank costs", async () => {
    const t = exportTables({
      ...input,
      from: "2025-12-15 00:00",
      to: "2025-12-15 23:00",
      costOptions: { ...GOLDEN_OPTS, pricesAsOf: "2020-01-01" },
      threshold: 0.5,
      overrides: [
        {
          ...input.overrides[0],
          from: "2025-12-15 01:00",
          to: "2025-12-15 01:00",
          value: null,
        } as ExportInput["overrides"][number],
      ],
    });
    expect(t.comparison.cheapest).toBeNull();
    expect(t.comparison.unpricedKwh.tou).toBeGreaterThan(0);
    expect(t.hourly[0]).toMatchObject({ costPerKwh: null, hourlyCost: null, counted: true });
    expect(t.rates).toEqual([]);
    expect(t.meta.find(([k]) => k === "Prices")?.[1]).toBe("All hours at prices from 2020-01-01");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await writeWorkbook(t)) as unknown as ArrayBuffer);
    expect((wb.getWorksheet("Plans") as ExcelJS.Worksheet).getRow(2).getCell(6).value).toBe("No");
  });

  it("cleaned basis and historical prices are labelled", () => {
    const t = exportTables({
      ...input,
      from: "2026-01-05 00:00",
      to: "2026-01-05 23:00",
      costOptions: { ...GOLDEN_OPTS, pricesAsOf: undefined, basis: "cleaned" },
    });
    expect(t.meta.find(([k]) => k === "Basis")?.[1]).toMatch(/Cleaned/);
    expect(t.meta.find(([k]) => k === "Prices")?.[1]).toBe("Prices in effect at the time");
    expect(t.rates.every((r) => r.effectiveFrom === "2025-11-01")).toBe(true);
  });

  it("raw layer shows what the quality class was", () => {
    const t = exportTables({
      ...input,
      layer: "raw",
      hours: applyLayer(hours, "raw"),
      from: "2026-08-25 00:00",
      to: "2026-08-25 00:00",
    });
    expect(t.hourly[0]?.quality).toBe("ok (was dropout)");
    expect(t.hourly[0]?.counted).toBe(true);
  });
});
