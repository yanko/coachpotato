import { describe, expect, it } from "vitest";
import {
  type AlignedHour,
  addDeviceHours,
  alignClampToMeter,
  coachStatement,
  deriveDeliveryRates,
  estimateCoachGaps,
  type HourRecord,
  instantToDeviceText,
  type MeterHourFull,
  mainHouseSeries,
  overlapSummary,
  percentOn,
  type StatementOptions,
} from "../src/index.ts";

const CLOCK = { mode: "fixed_offset", offsetMinutes: -240 } as const;
const hour = (deviceText: string, kwh: number | null, included = true): HourRecord => ({
  deviceText,
  kwh,
  raw: kwh === null ? [] : [kwh],
  cls: kwh === null ? "gap" : "ok",
  included,
  duplicate: false,
});

/** Synthetic site: main house = 1 kWh + 0.5 at 18:00 local; coach = 0.2 + 0.1·(hour % 3). */
function site(days: number, startUtc = "2026-01-01T05:00:00Z") {
  const meter: MeterHourFull[] = [];
  const clamp: HourRecord[] = [];
  const t0 = Date.parse(startUtc);
  for (let i = 0; i < days * 24; i++) {
    const startIso = new Date(t0 + i * 3600_000).toISOString();
    const localHour = Number(instantToDeviceText(startIso, "local_with_dst").slice(11, 13));
    const coach = 0.2 + 0.1 * (localHour % 3);
    const main = 1 + (localHour === 18 ? 0.5 : 0);
    const kwh = Math.round((coach + main) * 1e6) / 1e6;
    const tou = localHour >= 7 && localHour < 11 ? 1 : localHour >= 11 && localHour < 17 ? 2 : 3;
    meter.push({
      startUtc: startIso,
      kwh,
      costCad: kwh * (tou === 1 ? 0.2 : tou === 2 ? 0.15 : 0.1),
      touCode: tou,
    });
    clamp.push(hour(instantToDeviceText(startIso, CLOCK), coach));
  }
  return { meter, clamp };
}

const OPTS: StatementOptions = {
  deliveryFixedPerDay: 1,
  deliveryCentsPerKwh: 3,
  regulatoryCentsPerKwh: 0.5,
  oer: [{ effectiveFrom: "2026-01-01", effectiveTo: null, percent: 20 }],
  hst: [{ effectiveFrom: "2000-01-01", effectiveTo: null, percent: 13 }],
  fixedCharge: { mode: "not_included" },
  by: "month",
};

describe("coach house on a shared meter", () => {
  it("aligns by UTC instant, derives the main house, clips and flags negative residuals", () => {
    const { meter, clamp } = site(2);
    clamp[5] = hour(clamp[5]?.deviceText ?? "", null);
    clamp[6] = hour(clamp[6]?.deviceText ?? "", 9, false);
    clamp[7] = hour(clamp[7]?.deviceText ?? "", 99);
    const a = alignClampToMeter(clamp, CLOCK, meter);
    expect(a).toHaveLength(48);
    expect(a[0]).toMatchObject({
      local: "2026-01-01 00:00",
      coachKwh: 0.2,
      tou: "off",
      coachEstimated: false,
    });
    expect(a[5]?.coachKwh).toBeNull();
    expect(a[6]?.coachKwh).toBeNull(); // excluded clamp hours don't count
    const main = mainHouseSeries(a);
    expect(main[0]).toMatchObject({ kwh: 1, negativeResidual: false });
    expect(main[5]).toMatchObject({ kwh: null, residual: null });
    expect(main[7]?.negativeResidual).toBe(true);
    expect(main[7]?.kwh).toBe(0);
    const ov = overlapSummary(a);
    expect(ov.hours).toBe(46);
    expect(ov.kwhShare).toBeGreaterThan(0.2);
    expect(overlapSummary([])).toMatchObject({ hours: 0, kwhShare: null, energyCostShare: null });
  });

  it("estimates gaps from the [month, hour] main-house profile, borrowing neighbours when thin", () => {
    const { meter, clamp } = site(59); // Jan + Feb
    // February is mostly missing: 10 measured days of 28.
    for (let i = 31 * 24 + 10 * 24; i < clamp.length; i++)
      clamp[i] = hour(clamp[i]?.deviceText ?? "", null);
    const a = alignClampToMeter(clamp, CLOCK, meter);
    const est = estimateCoachGaps(a);
    const filled = est.filter((h) => h.coachEstimated);
    expect(filled).toHaveLength(18 * 24);
    // The main house is the same shape in both months, so the estimate recovers the clamp.
    const h18 = filled.find((h) => h.local.endsWith("18:00"));
    expect(h18?.coachKwh).toBeCloseTo(0.2, 6);
    // Without any measured month nearby nothing is estimated.
    const none = estimateCoachGaps(a.map((h) => ({ ...h, coachKwh: null })));
    expect(none.every((h) => h.coachKwh === null)).toBe(true);
    // A strict coverage requirement with a tiny window leaves February alone.
    const strict = estimateCoachGaps(a, { minCoverage: 0.9, maxWindow: 0 });
    expect(strict.filter((h) => h.coachEstimated)).toHaveLength(0);
  });

  it("derives delivery ($/day + ¢/kWh) and regulatory (¢/kWh) from bills", () => {
    const bills = [
      { days: 30, kwh: 900 },
      { days: 31, kwh: 1200 },
      { days: 29, kwh: 700 },
    ].map((b) => ({ ...b, delivery: 1.2 * b.days + 0.03 * b.kwh, regulatory: 0.006 * b.kwh }));
    const r = deriveDeliveryRates(bills);
    expect(r?.deliveryFixedPerDay).toBeCloseTo(1.2, 9);
    expect(r?.deliveryCentsPerKwh).toBeCloseTo(3, 9);
    expect(r?.regulatoryCentsPerKwh).toBeCloseTo(0.6, 9);
    expect(r?.deliveryMaxErrorCad).toBeLessThan(1e-9);
    expect(deriveDeliveryRates(bills.slice(0, 1))).toBeNull();
    expect(
      deriveDeliveryRates([
        { days: 1, kwh: 1, delivery: 1, regulatory: 1 },
        { days: 2, kwh: 2, delivery: 2, regulatory: 2 },
      ]),
    ).toBeNull();
  });

  it("effective-dated percentages", () => {
    const rows = [
      { effectiveFrom: "2025-01-01", effectiveTo: "2025-12-31", percent: 10 },
      { effectiveFrom: "2026-01-01", effectiveTo: null, percent: 20 },
    ];
    expect(percentOn(rows, "2025-06-01")).toBe(0.1);
    expect(percentOn(rows, "2027-01-01")).toBe(0.2);
    expect(percentOn(rows, "2024-01-01")).toBe(0);
  });

  it("statement per month: periods, volumetric charges, OER on the subtotal, HST, fixed charge modes", () => {
    const { meter, clamp } = site(2);
    const a = alignClampToMeter(clamp, CLOCK, meter);
    const { rows, total } = coachStatement(a, OPTS);
    expect(rows).toHaveLength(1);
    const r = rows[0] as (typeof rows)[number];
    expect(r).toMatchObject({
      key: "2026-01",
      from: "2026-01-01",
      to: "2026-01-31",
      meterHours: 48,
      estimated: false,
    });
    expect(r.coachKwh).toBeCloseTo(2 * 24 * 0.3 + 0, 6); // mean coach 0.3 over 48 h
    const sub = r.energyCad + r.deliveryCad + r.regulatoryCad;
    expect(r.deliveryCad).toBeCloseTo(r.coachKwh * 0.03, 9);
    expect(r.regulatoryCad).toBeCloseTo(r.coachKwh * 0.005, 9);
    expect(r.oerCad).toBeCloseTo(-0.2 * sub, 9);
    expect(r.hstCad).toBeCloseTo(0.13 * sub, 9);
    expect(r.usageAllInCad).toBeCloseTo(sub * 0.93, 9);
    const parts = r.byPeriod.off.allInCad + r.byPeriod.mid.allInCad + r.byPeriod.on.allInCad;
    expect(parts).toBeCloseTo(r.usageAllInCad, 9);
    expect(r.fixedChargeCad).toBeNull();
    expect(r.fixedChargeAccountCad).toBe(31);
    expect(total.usageAllInCad).toBeCloseTo(r.usageAllInCad, 9);
    expect(total.kwhShare).toBeCloseTo(r.kwhShare ?? 0, 9);

    const share = coachStatement(a, { ...OPTS, fixedCharge: { mode: "kwh_share" } }).rows[0];
    expect(share?.fixedChargeCad).toBeCloseTo(31 * (share?.kwhShare ?? 0) * 0.93, 9);
    expect(
      coachStatement(a, { ...OPTS, fixedCharge: { mode: "half" } }).rows[0]?.fixedChargeCad,
    ).toBeCloseTo(31 * 0.5 * 0.93, 9);
    const pct = coachStatement(a, { ...OPTS, fixedCharge: { mode: "fixed_percent", percent: 25 } });
    expect(pct.rows[0]?.fixedChargeCad).toBeCloseTo(31 * 0.25 * 0.93, 9);
    expect(pct.total.fixedChargeCad).toBeCloseTo(31 * 0.25 * 0.93, 9);
    expect(
      coachStatement(a, { ...OPTS, fixedCharge: { mode: "none" } }).rows[0]?.fixedChargeAccountCad,
    ).toBe(0);
  });

  it("statement per bill period and date range; low coverage is marked estimated", () => {
    const { meter, clamp } = site(10);
    for (let i = 0; i < 4 * 24; i++) clamp[i] = hour(clamp[i]?.deviceText ?? "", null);
    const a: AlignedHour[] = estimateCoachGaps(alignClampToMeter(clamp, CLOCK, meter));
    const bills = [
      { periodStart: "2026-01-01", periodEnd: "2026-01-05" },
      { periodStart: "2026-01-05", periodEnd: "2026-01-20" },
    ];
    const { rows, total } = coachStatement(a, {
      ...OPTS,
      by: "bill",
      bills,
      from: "2026-01-02",
      to: "2026-01-08",
    });
    expect(rows.map((r) => [r.key, r.from, r.to, r.days])).toEqual([
      ["2026-01-01", "2026-01-02", "2026-01-04", 3],
      ["2026-01-05", "2026-01-05", "2026-01-08", 4],
    ]);
    expect(rows[0]?.estimated).toBe(true);
    expect(rows[0]?.estimatedKwh).toBeGreaterThan(0);
    expect(rows[1]?.estimated).toBe(false);
    expect(total).toMatchObject({ key: "total", days: 7, from: "2026-01-02", to: "2026-01-08" });
    expect(total.estimated).toBe(true);
    // Shares compare the same hours: the 4 missing days count on neither side.
    const plain = coachStatement(alignClampToMeter(clamp, CLOCK, meter), {
      ...OPTS,
      by: "month",
    }).total;
    expect(plain.knownMeterKwh).toBeLessThan(plain.meterKwh);
    expect(plain.kwhShare).toBeCloseTo(plain.coachKwh / plain.knownMeterKwh, 9);
    // Hours outside every bill period are left out.
    expect(coachStatement(a, { ...OPTS, by: "bill", bills: [] }).rows).toEqual([]);
    expect(addDeviceHours("2026-01-01 00:00", 1)).toBe("2026-01-01 01:00");
  });
});
