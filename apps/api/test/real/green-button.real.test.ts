/** Real Hydro One Green Button export vs the account holder's figures (local only). */
import {
  billFromComponents,
  classifyTou,
  instantToDeviceText,
  oebHolidays,
  parseEspi,
  pricingParts,
} from "@coachpotato/core";
import { expect, it } from "vitest";
import { makeApp, setupAdmin, upload } from "../helpers.ts";
import { describeReal, goldens as g, realFile } from "./goldens.ts";

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describeReal("real Green Button export", () => {
  it("intervals: count, TOU class vs the utility's tou, estimated hours", () => {
    const r = parseEspi(realFile("espi"));
    expect(r.readings).toHaveLength(g.espi.intervals);
    const holidays = new Set([2025, 2026, 2027].flatMap((y) => oebHolidays(y).map((h) => h.date)));
    const matches = r.readings.filter((x) => {
      const parts = pricingParts(
        instantToDeviceText(x.startUtc, "device_standard_time"),
        "device_standard_time",
      );
      return classifyTou(parts, holidays) === x.tou;
    }).length;
    expect(matches).toBe(g.espi.touMatch);
    expect(sum(r.readings.map((x) => x.costCad ?? 0))).toBeCloseTo(g.espi.utilityEnergyCostCad, 1);
    const est = r.readings.filter((x) => x.quality === 8);
    expect(est).toHaveLength(g.espi.estimatedHours);
    const dates = new Set(
      est.map((x) => instantToDeviceText(x.startUtc, "local_with_dst").slice(0, 10)),
    );
    for (const d of g.espi.estimatedDatesInclude) expect(dates).toContain(d);
  });

  it("bills: periods, span, kWh, total charges and every component", () => {
    const { bills } = parseEspi(realFile("espi"));
    expect(bills).toHaveLength(g.bills.count);
    expect(bills[0]?.periodStart).toBe(g.bills.firstStart);
    expect(bills.at(-1)?.periodEnd).toBe(g.bills.lastEnd);
    expect(sum(bills.map((b) => b.days))).toBe(g.bills.days);
    expect(sum(bills.map((b) => b.kwh ?? 0))).toBeCloseTo(g.bills.kwh, 1);
    expect(sum(bills.map((b) => b.components.totalCharges ?? 0))).toBeCloseTo(
      g.bills.totalChargesCad,
      2,
    );
    for (const [k, v] of Object.entries(g.bills.components))
      expect(sum(bills.map((b) => b.components[k as "hst"] ?? 0)), k).toBeCloseTo(v as number, 2);
  });

  it("bill formula: OER and HST on the same pre-rebate subtotal (first bill)", () => {
    const b = parseEspi(realFile("espi")).bills[0];
    const c = b?.components ?? {};
    expect(b?.periodStart).toBe(g.bills.firstBill.periodStart);
    const r = billFromComponents({
      energyCad: (c.offPeak ?? 0) + (c.midPeak ?? 0) + (c.onPeak ?? 0),
      deliveryCad: c.delivery ?? 0,
      regulatoryCad: c.regulatory ?? 0,
      oerRate: g.bills.firstBill.oerRate,
      hstRate: g.bills.firstBill.hstRate,
    });
    expect(r).toEqual({
      subtotalCad: g.bills.firstBill.subtotalCad,
      oerCad: g.bills.firstBill.oerCad,
      hstCad: g.bills.firstBill.hstCad,
      totalCad: g.bills.firstBill.totalCad,
    });
    expect(c.totalCharges).toBe(g.bills.firstBill.totalCad);
  });

  it("our energy cost and the account's plan comparison on meter data", async () => {
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    await upload(app, s, [{ name: "gb.xml", bytes: realFile("espi") }]);
    const meter = (await app.inject({ url: "/api/sensors", headers: s.headers }))
      .json()
      .sensors.find((x: { kind: string }) => x.kind === "meter");
    const hist = (
      await app.inject({
        url: `/api/analytics/costs?sensor=${meter.id}&prices=historical`,
        headers: s.headers,
      })
    ).json().comparison;
    expect(Math.abs(hist.all.tou / 100 - g.espi.ourEnergyCostCad)).toBeLessThanOrEqual(
      g.espi.tolCad,
    );
    const cur = (
      await app.inject({
        url: `/api/analytics/costs?sensor=${meter.id}&prices=current`,
        headers: s.headers,
      })
    ).json().comparison;
    expect(cur.pricesAsOf).toBe(g.plans.pricesAsOf);
    const tol = g.plans.tolCad;
    expect(Math.abs(cur.all.tou / 100 - g.plans.touCad)).toBeLessThanOrEqual(tol);
    expect(Math.abs(cur.all.tiered / 100 - g.plans.tieredCad)).toBeLessThanOrEqual(tol);
    // ULO is checked strictly only once the expected figure is confirmed (see the goldens note).
    if (g.plans.uloConfirmed !== false)
      expect(Math.abs(cur.all.ulo / 100 - g.plans.uloCad)).toBeLessThanOrEqual(tol);
    expect(cur.all.tou).toBeLessThan(cur.all.tiered);
    expect(cur.all.tiered).toBeLessThan(cur.all.ulo);
  });

  it("offset detection suggests the clamp's fixed offset; estimated hours meet clamp dropouts", async () => {
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    await upload(app, s, [
      { name: "HH.CSV", bytes: realFile("hh") },
      { name: "gb.xml", bytes: realFile("espi") },
    ]);
    const check = (
      await app.inject({ url: "/api/analytics/meter-check", headers: s.headers })
    ).json();
    const rOf = (mode: string, off?: number) =>
      check.detection.candidates.find(
        (c: { clock: { mode: string; offsetMinutes?: number } }) =>
          c.clock.mode === mode && (off === undefined || c.clock.offsetMinutes === off),
      )?.r;
    expect(check.detection.best.clock).toEqual({
      mode: g.offset.bestMode,
      offsetMinutes: g.offset.bestOffsetMinutes,
    });
    expect(Math.abs(rOf("fixed_offset", -240) - g.offset.rFixedMinus4)).toBeLessThanOrEqual(
      g.offset.tol,
    );
    expect(Math.abs(rOf("local_with_dst") - g.offset.rLocalWallTime)).toBeLessThanOrEqual(
      g.offset.tol,
    );
    expect(Math.abs(rOf("fixed_offset", -300) - g.offset.rEst)).toBeLessThanOrEqual(g.offset.tol);
    expect(check.estimated.hours).toBe(g.espi.estimatedHours);
    expect(check.estimated.clampMissing).toBeGreaterThan(0);
  });
});
