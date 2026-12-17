/** Green Button meter: analytics on meter hours, clock check, audited clock apply. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEspi } from "@coachpotato/core";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { fixture, makeApp, SYNTHETIC, setupAdmin, upload } from "./helpers.ts";

describe("meter analytics and clock check", () => {
  it("prices meter hours, reports the clock check, applies a clock with an audit row", async () => {
    const { app, db } = await makeApp();
    const s = await setupAdmin(app);
    await upload(app, s, [
      { name: "HH.CSV", bytes: fixture("HH.CSV") },
      { name: "gb.xml", bytes: readFileSync(join(SYNTHETIC, "espi-hourly.synthetic.xml")) },
    ]);
    const sensors = (await app.inject({ url: "/api/sensors", headers: s.headers })).json().sensors;
    const clamp = sensors.find((x: { kind: string }) => x.kind === "ct");
    const meter = sensors.find((x: { kind: string }) => x.kind === "meter");

    // Meter hours run through the hourly analytics on fixed EST text.
    const hourly = (
      await app.inject({
        url: `/api/analytics/hourly?sensor=${meter.id}&from=2026-01-15 00:00&to=2026-01-16 23:00`,
        headers: s.headers,
      })
    ).json();
    const texts = hourly.points
      .filter((p: { kwh: number | null }) => p.kwh !== null)
      .map((p: { t: string }) => p.t);
    expect(texts).toEqual([
      "2026-01-15 00:00",
      "2026-01-15 01:00",
      "2026-01-15 02:00",
      "2026-01-16 07:00",
      "2026-01-16 12:00",
    ]);

    const check = (
      await app.inject({ url: `/api/analytics/meter-check?sensor=${clamp.id}`, headers: s.headers })
    ).json();
    expect(check.meter).toMatchObject({ id: meter.id, hours: 5 });
    expect(check.current.label).toBe("UTC−05:00 all year");
    expect(check.detection.candidates).toHaveLength(7);
    expect(check.estimated).toMatchObject({ hours: 1, dates: ["2026-01-16"] });
    expect(check.estimated.rows[0]).toMatchObject({
      startUtc: "2026-01-16T17:00:00.000Z",
      local: "2026-01-16 12:00",
      kwh: 1.6,
    });

    const bad = await app.inject({
      method: "POST",
      url: `/api/sensors/${clamp.id}/clock`,
      headers: s.headers,
      payload: { clockMode: "fixed_offset" },
    });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({
      method: "POST",
      url: `/api/sensors/${clamp.id}/clock`,
      headers: s.headers,
      payload: { clockMode: "fixed_offset", clockOffsetMinutes: -240, r: 0.5 },
    });
    expect(ok.json()).toEqual({
      clock: { mode: "fixed_offset", offsetMinutes: -240 },
      label: "UTC−04:00 all year",
    });
    const row = db.$client
      .prepare(
        "SELECT after_json FROM audit_log WHERE action = 'sensor.clock.apply' ORDER BY id DESC",
      )
      .get() as { after_json: string };
    expect(JSON.parse(row.after_json)).toMatchObject({
      clockMode: "fixed_offset",
      clockOffsetMinutes: -240,
      r: 0.5,
    });
    // Readings were re-derived: the first clamp hour now starts at 04:00 UTC.
    const first = db.$client
      .prepare(
        "SELECT period_key, period_start_utc FROM readings WHERE sensor_id = ? AND granularity = 'hour' ORDER BY period_key LIMIT 1",
      )
      .get(clamp.id) as { period_key: string; period_start_utc: string };
    expect(first.period_start_utc.slice(11, 16)).toBe(
      new Date(Date.parse(`${first.period_key.replace(" ", "T")}:00-04:00`))
        .toISOString()
        .slice(11, 16),
    );
  });
});

describe("plan advice on a shared meter (EFC-10)", () => {
  it("leads with the whole account when the meter has data; the clamp is the fallback", {
    timeout: 20_000,
  }, async () => {
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    const get = async (url: string) => (await app.inject({ url, headers: s.headers })).json();
    await upload(app, s, [{ name: "HH.CSV", bytes: fixture("HH.CSV") }]);
    const clampOnly = (await get("/api/analytics/overview")).costs;
    // No meter data: the sub-unit clamp's own comparison, flagged as the coach house only.
    expect(clampOnly).toMatchObject({ source: "sensor", subUnit: true });

    await upload(app, s, [
      { name: "gb.xml", bytes: readFileSync(join(SYNTHETIC, "espi-hourly.synthetic.xml")) },
    ]);
    const sensors = (await get("/api/sensors")).sensors;
    const clamp = sensors.find((x: { kind: string }) => x.kind === "ct");
    const meter = sensors.find((x: { kind: string }) => x.kind === "meter");
    const o = await get("/api/analytics/overview");
    expect(o.sensor.id).toBe(clamp.id); // the dashboard still shows the clamp's usage
    expect(o.costs).toMatchObject({ source: "account", sensorId: meter.id });
    const onMeter = (await get(`/api/analytics/costs?sensor=${meter.id}`)).comparison;
    expect(o.costs.complete).toEqual(onMeter.complete);
    expect(o.costs.cheapest).toBe(onMeter.cheapest);

    await app.inject({
      method: "PATCH",
      url: `/api/sensors/${clamp.id}`,
      headers: s.headers,
      payload: { settings: { role: "whole_home" } },
    });
    expect((await get("/api/analytics/overview")).costs).toMatchObject({
      source: "sensor",
      subUnit: false,
      sensorId: clamp.id,
      complete: clampOnly.complete,
    });
  });
});

describe("coach-house statement, Efergy-first (EFC-6)", () => {
  it("costs the clamp alone as Estimated, follows the settings, needs a sub-unit clamp", {
    timeout: 20_000,
  }, async () => {
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    const get = async (url: string) => (await app.inject({ url, headers: s.headers })).json();
    expect(await get("/api/coach")).toMatchObject({ available: false });
    await upload(app, s, [{ name: "HH.CSV", bytes: fixture("HH.CSV") }]);

    // Efergy only: every month has a cost, all Estimated, from the published R1 table.
    const r = await get("/api/coach");
    expect(r).toMatchObject({
      available: true,
      meter: null,
      mainHouse: null,
      estimate: false,
      fixedCharge: { mode: "not_included" },
      rateMethod: "table",
      rateClass: "R1",
      plan: "tou",
    });
    expect(r.statement.rows.length).toBeGreaterThan(10);
    // The header's range is the data itself, not the whole months its rows span.
    expect(r.statement.total).toMatchObject({ from: "2025-12-01", to: "2026-12-31" });
    expect(r.dataRange).toEqual({ from: "2025-12-15", to: "2026-12-10" }); // HH.CSV's first and last hour
    for (const row of r.statement.rows) {
      expect(row.costProvenance).toBe("estimated");
      expect(row.usageAllInCad).toBeGreaterThan(0);
      expect(row.deliveryCad).toBeGreaterThan(0);
    }
    // Each month is priced with the row in effect: December 2025 with 2025's rates (seeded
    // since v0.6.1), mid-2026 with the July row (the DRP cap changed July 1).
    const methods = (key: string) =>
      r.statement.rows.find((x: { key: string }) => x.key === key)?.methods;
    expect(methods("2025-12")).toEqual(["Table R1 from 2025-07-01"]);
    expect(methods("2026-03")).toEqual(["Table R1 from 2026-01-01"]);
    expect(methods("2026-08")).toEqual(["Table R1 from 2026-07-01"]);
    expect(r.warnings).toEqual([]);

    await app.inject({
      method: "PUT",
      url: "/api/settings/coach.fixedCharge",
      headers: s.headers,
      payload: { value: { mode: "half", percent: null } },
    });
    await app.inject({
      method: "PUT",
      url: "/api/settings/coach.rates",
      headers: s.headers,
      payload: {
        value: { deliveryFixedPerDay: 1, deliveryCentsPerKwh: 3, regulatoryCentsPerKwh: 0.5 },
      },
    });
    const half = await get("/api/coach?from=2026-01-15&to=2026-01-16");
    expect(half.rateMethod).toBe("settings");
    expect(half.statement.rows[0]).toMatchObject({ key: "2026-01", days: 2 });
    expect(half.statement.rows[0].methods).toEqual(["Rates from Settings"]);
    expect(half.statement.rows[0].fixedChargeCad).toBeGreaterThan(0);

    // The Excel export has the Coach-house sheet without a meter.
    const x = await app.inject({
      url: "/api/export/xlsx?from=2026-01-15 00:00&to=2026-01-16 23:00",
      headers: s.headers,
    });
    expect(x.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(new Uint8Array(x.rawPayload).buffer as ArrayBuffer);
    const sheet = wb.getWorksheet("Coach-house");
    if (!sheet) throw new Error("no Coach-house sheet");
    const header = (sheet.getRow(1).values as unknown[]).filter(Boolean);
    expect(header).toEqual(expect.arrayContaining(["kWh", "Cost", "Rates", "Off-peak kWh"]));
    expect(sheet.getRow(2).getCell(header.indexOf("Cost") + 1).value).toBe("Estimated");
    expect(sheet.getRow(3).getCell(1).value).toBe("Total");

    const clamp = (await get("/api/sensors")).sensors.find(
      (x: { kind: string }) => x.kind === "ct",
    );
    await app.inject({
      method: "PATCH",
      url: `/api/sensors/${clamp.id}`,
      headers: s.headers,
      payload: { settings: { role: "whole_home" } },
    });
    expect((await get("/api/coach")).reason).toMatch(/whole home/);
  });
});

/**
 * SPEC §4.5 goldens on the synthetic site (scripts/fixtures/site.mjs): the clamp runs on fixed
 * UTC−04:00; the shared meter is main house + coach house for Jan–Apr 2026 with four bills.
 */
interface StatementRow {
  key: string;
  to: string;
  kwh: number;
  usageAllInCad: number;
  estimateUsageAllInCad: number;
  billedMinusEstimateCad: number | null;
  kwhProvenance: string;
  costProvenance: string;
  kwhBySource: { measured: number; meter: number; pattern: number };
  methods: string[];
}
const round2 = (x: number) => Math.round(x * 100) / 100;

describe("synthetic shared meter: clock check, bills and coach-house statement", () => {
  it("suggests UTC−4, derives the rates and splits the coach house's cost", {
    timeout: 20_000,
  }, async () => {
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    await upload(app, s, [
      { name: "HH.CSV", bytes: fixture("HH.CSV") },
      { name: "gb.xml", bytes: fixture("green-button.synthetic.xml") },
    ]);
    const get = async (url: string) => (await app.inject({ url, headers: s.headers })).json();

    const check = await get("/api/analytics/meter-check");
    expect(check.meter.hours).toBe(2879);
    expect(check.suggestion).toMatchObject({
      clock: { mode: "fixed_offset", offsetMinutes: -240 },
      n: 2649,
    });
    const r = (label: RegExp) =>
      check.detection.candidates.find((c: { label: string }) => label.test(c.label))?.r;
    expect(r(/UTC−04:00/)).toBeCloseTo(0.5118, 3);
    expect(r(/Toronto local/)).toBeCloseTo(0.386, 3);
    expect(r(/UTC−05:00/)).toBeCloseTo(0.2976, 3);
    expect(check.estimated).toMatchObject({ hours: 6, clampMissing: 6, dates: ["2026-04-12"] });

    const bills = (await get("/api/bills")).bills;
    expect(
      bills.map((b: { periodStart: string; days: number }) => [b.periodStart, b.days]),
    ).toEqual([
      ["2026-01-01", 31],
      ["2026-02-01", 29],
      ["2026-03-02", 30],
      ["2026-04-01", 30],
    ]);
    expect(bills.map((b: { totalCad: number }) => b.totalCad)).toEqual([
      410.21, 337.33, 342.52, 290.81,
    ]);
    expect(bills.map((b: { equalBilling: boolean }) => b.equalBilling)).toEqual([
      false,
      true,
      false,
      false,
    ]);

    // Our TOU classification at the prices of the day reproduces the meter's own interval costs.
    const sensors = (await get("/api/sensors")).sensors;
    const meter = sensors.find((x: { kind: string }) => x.kind === "meter");
    const hist = (await get(`/api/analytics/costs?sensor=${meter.id}&prices=historical`))
      .comparison;
    const intervals = parseEspi(fixture("green-button.synthetic.xml")).readings;
    const utilityCad = intervals.reduce((sum, x) => sum + (x.costCad ?? 0), 0);
    expect(hist.all.kwh).toBeCloseTo(8585.396, 3);
    expect(Math.abs(hist.all.tou / 100 - utilityCad)).toBeLessThan(0.05);

    const clamp = sensors.find((x: { kind: string }) => x.kind === "ct");
    await app.inject({
      method: "POST",
      url: `/api/sensors/${clamp.id}/clock`,
      headers: s.headers,
      payload: { clockMode: "fixed_offset", clockOffsetMinutes: -240 },
    });

    const plain = await get("/api/coach?estimate=false");
    expect(plain.overlap.hours).toBe(2649);
    expect(plain.overlap.coachKwh).toBeCloseTo(4165.2, 2);
    expect(plain.overlap.meterKwh).toBeCloseTo(7906.135, 3);
    expect(plain.overlap.coachEnergyCad).toBeCloseTo(519.96, 2);
    expect(plain.overlap.kwhShare * 100).toBeCloseTo(52.68, 2);
    expect(plain.overlap.energyCostShare * 100).toBeCloseTo(53.16, 2);
    expect(plain.mainHouse.negativeResidualHours).toBe(61);
    // The bills were made with 1.15 $/day + 3.4 ¢/kWh (± $1 noise) and 0.61 ¢/kWh regulatory.
    expect(plain.derivedRates).toMatchObject({ bills: 4 });
    expect(plain.derivedRates.deliveryFixedPerDay).toBeCloseTo(1.2989, 4);
    expect(plain.derivedRates.deliveryCentsPerKwh).toBeCloseTo(3.1862, 4);
    expect(plain.derivedRates.deliveryMaxErrorCad).toBeLessThan(1);
    expect(plain.derivedRates.regulatoryCentsPerKwh).toBeCloseTo(0.61, 4);

    // Gap estimation: the meter method fills the 230 hours under the meter with 345.28 kWh (the
    // model's true load is 341.53); hours outside it fall back to the weekly pattern.
    const byBill = (await get("/api/coach?by=bill&estimate=true")).statement;
    expect(
      byBill.rows.map((x: StatementRow) => [
        x.key,
        x.to,
        round2(x.kwh),
        round2(x.kwhBySource.meter),
        x.kwhProvenance,
        x.costProvenance,
        round2(x.usageAllInCad),
      ]),
    ).toEqual([
      ["2026-01-01", "2026-01-31", 1357.72, 0, "measured", "billed", 197.35],
      ["2026-02-01", "2026-03-01", 1277.35, 0, "measured", "billed", 184.74],
      ["2026-03-02", "2026-03-31", 1050.19, 293.52, "estimated", "billed", 155.2],
      ["2026-04-01", "2026-04-30", 825.22, 51.76, "measured", "billed", 119.14],
    ]);
    const bt = byBill.total;
    expect(bt.kwh).toBeCloseTo(4510.48, 2);
    expect(bt.kwhBySource.meter).toBeCloseTo(345.28, 2);
    expect(bt.usageAllInCad).toBeCloseTo(656.42, 2);
    const split = Object.fromEntries(
      (["off", "mid", "on"] as const).map((k) => [k, round2(bt.byPeriod[k].kwh)]),
    );
    expect(split).toEqual({ off: 3103.52, mid: 597.35, on: 809.61 });

    // Golden (SPEC §7): on billed periods the estimate (RPP price of the day × line loss plus
    // rates fitted to the four bills) lands within $0.50 a period and $0.10 overall of the bill.
    for (const x of byBill.rows as StatementRow[]) {
      expect(x.billedMinusEstimateCad).not.toBeNull();
      expect(Math.abs(x.billedMinusEstimateCad as number)).toBeLessThan(0.5);
    }
    expect(Math.abs(bt.billedMinusEstimateCad)).toBeLessThan(0.1);

    // By month the statement runs the clamp's whole range: billed where the bills reach,
    // estimated (fit to the bills) elsewhere, pattern-filled where the meter isn't there.
    const est = (await get("/api/coach?estimate=true")).statement;
    const months = est.rows.map((x: StatementRow) => [
      x.key,
      x.costProvenance,
      x.methods.join("|"),
    ]);
    expect(months.slice(0, 6)).toEqual([
      ["2025-12", "estimated", "Fit to 4 bills"],
      ["2026-01", "billed", "Bill 2026-01-01"],
      ["2026-02", "billed", "Bill 2026-02-01"],
      ["2026-03", "billed", "Bill 2026-02-01|Bill 2026-03-02"],
      ["2026-04", "billed", "Bill 2026-04-01"],
      ["2026-05", "estimated", "Fit to 4 bills"],
    ]);
    expect(est.total.kwhBySource.meter).toBeCloseTo(345.28, 2);
    expect(est.total.kwhBySource.pattern).toBeGreaterThan(0);
    expect(est.total.usageAllInCad).toBeGreaterThan(bt.usageAllInCad);
  });
});
