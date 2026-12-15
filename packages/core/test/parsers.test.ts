import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  detectFileKind,
  detectGranularity,
  impliedRates,
  isEspiXml,
  isRetailCustomerXml,
  normalizePeriodLabel,
  parseEfergyCsv,
  parseEspi,
  parseXlsxHourly,
  plainCellValue,
  RetailCustomerError,
  stripControlChars,
} from "../src/index.ts";
import { fixture, synthetic, XLSX } from "./helpers.ts";

describe("ING-1 Efergy CSV", () => {
  it("parses HH: CRLF, padded values, sensor id from header", () => {
    const r = parseEfergyCsv(fixture("HH.CSV"));
    expect(r.granularity).toBe("hour");
    expect(r.sensorIds).toEqual(["000000"]);
    expect(r.rows).toHaveLength(8465);
    expect(r.errors).toEqual([]);
    expect(r.rows[0]).toEqual({
      line: 2,
      sensorId: "000000",
      deviceText: "2025-12-15 00:00",
      kwh: 1.86,
    });
    expect(r.rows.at(-1)).toMatchObject({ deviceText: "2026-12-10 11:00", kwh: 2.65 });
  });

  it("parses DD and strips the NUL byte inside the quoted date", () => {
    const bytes = fixture("DD.CSV");
    expect(bytes.includes(0)).toBe(true);
    const r = parseEfergyCsv(bytes);
    expect(r.granularity).toBe("day");
    expect(r.rows).toHaveLength(30);
    expect(r.rows[0]).toMatchObject({ deviceText: "2026-11-10", kwh: 21.53 });
    expect(r.rows.every((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.deviceText))).toBe(true);
  });

  it("parses MM (23 months, no 2026-06)", () => {
    const r = parseEfergyCsv(fixture("MM.CSV"));
    expect(r.granularity).toBe("month");
    expect(r.rows.map((x) => x.deviceText)).not.toContain("2026-06");
    expect(r.rows).toHaveLength(23);
    expect(r.rows.find((x) => x.deviceText === "2026-10")?.kwh).toBe(798.24);
  });

  it("detects granularity from content, not filename", () => {
    expect(detectGranularity("2025-12-15 00:00")).toBe("hour");
    expect(detectGranularity("2026-11-14")).toBe("day");
    expect(detectGranularity("2024-12")).toBe("month");
    expect(detectGranularity("14/12/2025")).toBeNull();
    // DD content under an HH name is still a daily file
    expect(parseEfergyCsv(fixture("DD.CSV")).granularity).toBe("day");
  });

  it("supports several sensors in one file", () => {
    const r = parseEfergyCsv(
      'Timestamp, Energy_000001_kWh, Energy_000002_kWh\r\n"2026-01-01 00:00", 1.00, 2.50\r\n',
    );
    expect(r.sensorIds).toEqual(["000001", "000002"]);
    expect(r.rows.map((x) => [x.sensorId, x.kwh])).toEqual([
      ["000001", 1],
      ["000002", 2.5],
    ]);
  });

  it("collects per-line errors without failing the file", () => {
    const text = [
      "Timestamp, Energy_000001_kWh",
      '"2026-01-01 00:00",   1.00',
      '"2026-02-30 00:00",   1.00',
      '"2026-01-01 01:00",   abc',
      '"2026-01-01",   5.00',
      '"2026-01-01 02:00",   1.00,  2.00',
      '"2026-01-01 03:00",   -1',
      "",
    ].join("\r\n");
    const r = parseEfergyCsv(text);
    expect(r.rows).toHaveLength(1);
    expect(r.errors.map((e) => e.line)).toEqual([3, 4, 5, 6, 7]);
  });

  it("rejects files that are not Efergy exports", () => {
    expect(() => parseEfergyCsv("Date,Value\r\n2026-01-01,1\r\n")).toThrow(/Timestamp/);
    expect(() => parseEfergyCsv("Timestamp, Power_W\r\n")).toThrow(/unexpected columns/);
    expect(() => parseEfergyCsv("Timestamp, Energy_000001_kWh\r\n\r\n")).toThrow(/no data rows/);
    expect(() => parseEfergyCsv("")).toThrow();
  });

  it("strips control characters", () => {
    expect(stripControlChars('"2026-11-14\u0000"\u0007')).toBe('"2026-11-14"');
    expect(stripControlChars("a\tb\r\n")).toBe("a\tb\r\n");
  });
});

describe("ING-2 xlsx (ExcelJS)", () => {
  it("imports the Sense sheet: 228 rows equal to HH, formula-only rows skipped", async () => {
    const x = await parseXlsxHourly(fixture(XLSX));
    expect(x.sheet).toBe("Sense");
    expect(x.rows).toHaveLength(228);
    expect(x.skippedRows).toHaveLength(120);
    expect(x.skippedRows[0]).toBe(230);
    expect(x.skippedRows.at(-1)).toBe(349);
    expect(x.errors).toEqual([]);
    const hh = new Map(parseEfergyCsv(fixture("HH.CSV")).rows.map((r) => [r.deviceText, r.kwh]));
    for (const r of x.rows) expect(hh.get(r.deviceText)).toBe(r.kwh);
    expect(x.rows[0]?.deviceText).toBe("2026-12-01 00:00");
    expect(x.rows.at(-1)?.deviceText).toBe("2026-12-10 11:00");
  });

  it("can target a sheet and fails clearly when no DateTime/kWh sheet exists", async () => {
    await expect(parseXlsxHourly(fixture(XLSX), { sheet: "Grid" })).rejects.toThrow(/DateTime/);
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("x").addRow(["foo", "bar"]);
    const buf = new Uint8Array(await wb.xlsx.writeBuffer());
    await expect(parseXlsxHourly(buf)).rejects.toThrow(/DateTime/);
  });

  it("handles serial numbers, formulas and bad values", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Data");
    ws.addRow(["Date Time", "KWH"]);
    ws.addRow([46357.041666666664, 1.5]); // serial number, float noise
    ws.addRow([new Date(Date.UTC(2026, 11, 1, 2)), { formula: "1+1", result: 2 }]);
    ws.addRow(["not a date", 1]);
    ws.addRow([new Date(Date.UTC(2026, 11, 1, 3)), "x"]);
    ws.addRow([null, { formula: "A1" }]);
    const buf = new Uint8Array(await wb.xlsx.writeBuffer());
    const x = await parseXlsxHourly(buf);
    expect(x.rows).toEqual([
      { row: 2, deviceText: "2026-12-01 01:00", kwh: 1.5 },
      { row: 3, deviceText: "2026-12-01 02:00", kwh: 2 },
    ]);
    expect(x.errors.map((e) => e.row)).toEqual([4, 5]);
    expect(x.skippedRows).toEqual([6]);
  });

  it("plainCellValue unwraps formula results and rich text", () => {
    expect(plainCellValue(null)).toBeNull();
    expect(plainCellValue({ formula: "A1", result: 3 } as never)).toBe(3);
    expect(plainCellValue({ formula: "A1" } as never)).toBeNull();
    expect(plainCellValue({ sharedFormula: "A1" } as never)).toBeNull();
    expect(plainCellValue({ formula: "A1", result: { error: "#N/A" } } as never)).toBeNull();
    expect(plainCellValue({ richText: [{ text: "a" }, { text: "b" }] } as never)).toBe("ab");
    expect(plainCellValue({ text: "link", hyperlink: "x" } as never)).toBe("link");
    expect(plainCellValue({ error: "#DIV/0!" } as never)).toBeNull();
  });

  it("normalises the Grid sheet's inconsistent period labels", async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(fixture(XLSX) as unknown as ArrayBuffer);
    const labels = new Set<string>();
    wb.getWorksheet("Grid")?.eachRow((row, n) => {
      if (n === 1) return;
      for (const c of [2, 4]) {
        const v = plainCellValue(row.getCell(c).value);
        if (typeof v === "string") labels.add(v);
      }
    });
    expect(labels).toContain("Summer Off-Peak");
    expect(labels).toContain("Summer-Off-Peak");
    const norm = [...labels].map((l) => normalizePeriodLabel(l));
    expect(norm.every((n) => n !== null)).toBe(true);
    expect(normalizePeriodLabel("Summer Off-Peak")).toEqual(
      normalizePeriodLabel("Summer-Off-Peak"),
    );
    expect(normalizePeriodLabel("Winter On-Peak")).toEqual({ season: "winter", period: "on" });
    expect(normalizePeriodLabel("mid")).toEqual({ season: null, period: "mid" });
    expect(normalizePeriodLabel("Shoulder")).toBeNull();
  });
});

describe("ING-3 Green Button ESPI", () => {
  it("parses the synthetic sample: UTC instants, Wh × 10^m → kWh, cost, tou, quality", () => {
    const r = parseEspi(synthetic("espi-hourly.synthetic.xml"));
    expect(r.errors).toEqual([]);
    expect(r).toMatchObject({ uom: 72, powerOfTenMultiplier: -3 });
    expect(r.readings).toEqual([
      {
        startUtc: "2026-01-15T05:00:00Z",
        durationS: 3600,
        kwh: 1.25,
        costCad: 0.125,
        tou: "off",
        quality: 0,
      },
      {
        startUtc: "2026-01-15T06:00:00Z",
        durationS: 3600,
        kwh: 0.98,
        costCad: 0.098,
        tou: "off",
        quality: 0,
      },
      {
        startUtc: "2026-01-15T07:00:00Z",
        durationS: 3600,
        kwh: 1.105,
        costCad: 0.1105,
        tou: "off",
        quality: 0,
      },
      {
        startUtc: "2026-01-16T12:00:00Z",
        durationS: 3600,
        kwh: 2.4,
        costCad: 0.48,
        tou: "on",
        quality: 0,
      },
      {
        startUtc: "2026-01-16T17:00:00Z",
        durationS: 3600,
        kwh: 1.6,
        costCad: 0.24,
        tou: "mid",
        quality: 8,
      },
    ]);
  });

  it("parses UsageSummary bills: every detail line, components, dates, equal billing", () => {
    const { bills } = parseEspi(synthetic("espi-hourly.synthetic.xml"));
    expect(bills).toHaveLength(2);
    const [a, b] = bills;
    expect(a).toMatchObject({
      periodStart: "2025-12-05",
      periodEnd: "2026-01-07",
      days: 33,
      billDate: "2026-01-13",
      dueDate: "2026-02-02",
      kwh: 900,
      equalBilling: true,
      quality: 0,
      components: {
        offPeak: 60,
        midPeak: 20,
        onPeak: 25,
        delivery: 80,
        regulatory: 6,
        oer: -38.2,
        hst: 24.83,
        totalElectricity: 105,
        totalCharges: 177.63,
        amountDue: 150,
      },
    });
    expect(a?.lines).toHaveLength(16);
    expect(a?.lines.find((l) => l.note.startsWith("Commodity"))).toMatchObject({
      amountCad: null,
      value: null,
    });
    expect(b).toMatchObject({ equalBilling: false, kwh: 780, days: 29 });
    expect(impliedRates(b?.components ?? {})).toEqual({
      subtotalCad: 160,
      oerRate: 0.2,
      hstRate: 0.13,
      residualCad: 0,
    });
  });

  it("bill summaries without detail lines fall back to the period totals", () => {
    const xml = `<feed><UsageSummary><billingPeriod><duration>86400</duration><start>0</start></billingPeriod>
      <costAdditionalLastPeriod>1234500</costAdditionalLastPeriod><overallConsumptionLastPeriod><powerOfTenMultiplier>0</powerOfTenMultiplier><value>5000</value></overallConsumptionLastPeriod></UsageSummary>
      <UsageSummary><billLastPeriod>1</billLastPeriod></UsageSummary></feed>`;
    const r = parseEspi(xml);
    expect(r.bills).toEqual([
      {
        periodStart: "1969-12-31",
        periodEnd: "1970-01-01",
        days: 1,
        billDate: null,
        dueDate: null,
        kwh: 5,
        components: { totalCharges: 12.345 },
        lines: [],
        equalBilling: false,
        quality: null,
      },
    ]);
    expect(r.errors).toEqual(["UsageSummary skipped: no billingPeriod"]);
  });

  it("refuses a customer-information (RetailCustomer) document, but not links to it", () => {
    const pii = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><content>
      <cust:Customer xmlns:cust="http://naesb.org/espi/customer"><cust:name>Example Person</cust:name></cust:Customer></content></entry></feed>`;
    expect(isRetailCustomerXml(pii)).toBe(true);
    expect(() => parseEspi(pii)).toThrow(RetailCustomerError);
    expect(
      isRetailCustomerXml('<feed><RetailCustomer xmlns="http://naesb.org/espi"/></feed>'),
    ).toBe(true);
    expect(
      isRetailCustomerXml('<feed><link href="x" type="espi-entry/RetailCustomer"/></feed>'),
    ).toBe(true);
    expect(
      isRetailCustomerXml(new TextDecoder().decode(synthetic("espi-hourly.synthetic.xml"))),
    ).toBe(false);
    expect(
      isRetailCustomerXml(
        '<feed><link href="https://x/RetailCustomer/1/UsagePoint" rel="up" type="espi-feed/UsagePoint"/></feed>',
      ),
    ).toBe(false);
  });

  it("applies powerOfTenMultiplier, dedupes identical readings, reports conflicts", () => {
    const reading = (start: number, value: number) =>
      `<IntervalReading><timePeriod><duration>3600</duration><start>${start}</start></timePeriod><value>${value}</value></IntervalReading>`;
    const xml = `<feed><entry><content><ReadingType><uom>72</uom><powerOfTenMultiplier>-3</powerOfTenMultiplier></ReadingType></content></entry>
      <entry><content><IntervalBlock>${reading(7200, 2000000)}${reading(3600, 1500000)}${reading(3600, 1500000)}${reading(0, 1)}${reading(0, 2)}
      <IntervalReading><timePeriod><start>x</start></timePeriod><value>1</value></IntervalReading></IntervalBlock></content></entry></feed>`;
    const r = parseEspi(xml);
    expect(r.powerOfTenMultiplier).toBe(-3);
    expect(r.readings.map((x) => x.kwh)).toEqual([0.000001, 1.5, 2]);
    expect(r.readings[0]).toMatchObject({ costCad: null, tou: null, quality: null });
    expect(r.errors).toHaveLength(2);
  });

  it("rejects unsupported units and mixed reading types", () => {
    expect(() => parseEspi("<feed><ReadingType><uom>38</uom></ReadingType></feed>")).toThrow(/72/);
    expect(() =>
      parseEspi(
        "<feed><ReadingType><uom>72</uom></ReadingType><ReadingType><uom>72</uom><powerOfTenMultiplier>3</powerOfTenMultiplier></ReadingType></feed>",
      ),
    ).toThrow(/Multiple/);
    expect(
      parseEspi(
        "<feed><ReadingType><uom>72</uom></ReadingType><ReadingType><uom>72</uom></ReadingType></feed>",
      ).readings,
    ).toEqual([]);
  });
});

describe("file-type detection by content", () => {
  it("detects every fixture", () => {
    for (const f of ["HH.CSV", "DD.CSV", "MM.CSV"])
      expect(detectFileKind(fixture(f))).toBe("efergy_csv");
    expect(detectFileKind(fixture(XLSX))).toBe("xlsx");
    expect(detectFileKind(synthetic("espi-hourly.synthetic.xml"))).toBe("espi_xml");
    expect(detectFileKind(new TextEncoder().encode("hello,world\n"))).toBe("unknown");
    expect(isEspiXml("<html><body>no</body></html>")).toBe(false);
  });
});
