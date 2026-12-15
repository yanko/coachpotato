/**
 * Guards the pnpm overrides on ExcelJS's transitive dependencies (unzipper, uuid, glob; see
 * pnpm-workspace.yaml and SECURITY.md). Our own code reads with `xlsx.load` and writes with
 * `xlsx.writeBuffer` (both JSZip); the streaming reader/writer below exercise the overridden
 * packages directly, so a breaking override fails here rather than in production.
 */
import { Readable, Writable } from "node:stream";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  applyLayer,
  exportTables,
  parseEfergyCsv,
  parseXlsxHourly,
  writeWorkbook,
} from "../src/index.ts";
import { GOLDEN_OPTS, hours } from "./fixture-hours.ts";
import { fixture, XLSX } from "./helpers.ts";

describe("Excel round trip (export → re-import)", () => {
  // A full-year workbook: slow under coverage on a 2-vCPU runner.
  it("re-imports the exported Hourly sheet exactly", { timeout: 20_000 }, async () => {
    const layered = applyLayer(hours, "calibrated");
    const tables = exportTables({
      sensorName: "Efergy 000000",
      layer: "calibrated",
      from: "2025-12-15 00:00",
      to: "2026-12-10 11:00",
      hours: layered,
      costOptions: GOLDEN_OPTS,
      issues: [],
      overrides: [],
      generatedAt: "2026-12-14T12:00:00Z",
      appVersion: "test",
    });
    const back = await parseXlsxHourly(await writeWorkbook(tables), { sheet: "Hourly" });
    expect(back.errors).toEqual([]);
    const exported = tables.hourly.filter((r) => r.kwh !== null);
    expect(exported.length).toBeGreaterThan(8000);
    expect(back.rows.map((r) => [r.deviceText, r.kwh])).toEqual(
      exported.map((r) => [r.dateTime, r.kwh]),
    );
    // Rows without a reading come back as skipped, never as zero.
    expect(back.skippedRows).toHaveLength(tables.hourly.length - exported.length);
  });

  it("round-trips the synthetic xlsx fixture's Sense rows through the parser", async () => {
    const first = await parseXlsxHourly(fixture(XLSX));
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Sense");
    ws.addRow(["DateTime", "kWh"]);
    for (const r of first.rows) {
      const [d, t] = r.deviceText.split(" ");
      const [y, m, day] = (d ?? "").split("-").map(Number);
      const [hh, mm] = (t ?? "").split(":").map(Number);
      ws.addRow([new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, day, hh, mm)), r.kwh]);
    }
    const again = await parseXlsxHourly(new Uint8Array(await wb.xlsx.writeBuffer()));
    expect(again.rows.map((r) => [r.deviceText, r.kwh])).toEqual(
      first.rows.map((r) => [r.deviceText, r.kwh]),
    );
  });
});

describe("ExcelJS streaming paths on the overridden packages", () => {
  it("WorkbookReader (unzipper) reads the synthetic fixture like xlsx.load", async () => {
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([fixture(XLSX)]), {
      worksheets: "emit",
      sharedStrings: "cache",
    });
    const names: string[] = [];
    let senseRows = 0;
    for await (const ws of reader) {
      const sheet = ws as unknown as { name: string } & AsyncIterable<unknown>;
      names.push(sheet.name);
      for await (const _row of sheet) if (sheet.name === "Sense") senseRows++;
    }
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(fixture(XLSX) as unknown as ArrayBuffer);
    expect(names).toEqual(wb.worksheets.map((w) => w.name));
    expect(senseRows).toBe(wb.getWorksheet("Sense")?.actualRowCount);
  });

  it("WorkbookWriter (archiver, glob) writes a file that re-imports", async () => {
    const chunks: Buffer[] = [];
    const sink = new Writable({
      write(c, _e, cb) {
        chunks.push(c as Buffer);
        cb();
      },
    });
    const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: sink });
    const ws = wb.addWorksheet("Data");
    ws.addRow(["DateTime", "kWh"]).commit();
    const hh = parseEfergyCsv(fixture("HH.CSV")).rows.slice(0, 24);
    for (const r of hh) {
      const [d, t] = r.deviceText.split(" ");
      const [y, m, day] = (d ?? "").split("-").map(Number);
      ws.addRow([
        new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, day, Number(t?.slice(0, 2)))),
        r.kwh,
      ]).commit();
    }
    ws.commit();
    await wb.commit();
    const back = await parseXlsxHourly(new Uint8Array(Buffer.concat(chunks)));
    expect(back.rows.map((r) => [r.deviceText, r.kwh])).toEqual(
      hh.map((r) => [r.deviceText, r.kwh]),
    );
  });

  it("uses the patched dependency versions", async () => {
    const { createRequire } = await import("node:module");
    const req = createRequire(createRequire(import.meta.url).resolve("exceljs"));
    const ver = (p: string) => (req(`${p}/package.json`) as { version: string }).version;
    const [uMaj, uMin, uPat] = ver("unzipper").split(".").map(Number);
    expect(uMaj === 0 && ((uMin ?? 0) > 12 || (uMin === 12 && (uPat ?? 0) >= 5))).toBe(true);
    const [idMaj, idMin, idPat] = ver("uuid").split(".").map(Number);
    expect(
      (idMaj ?? 0) > 11 ||
        (idMaj === 11 && ((idMin ?? 0) > 1 || (idMin === 1 && (idPat ?? 0) >= 1))),
    ).toBe(true);
  });
});
