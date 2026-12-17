import { describe, expect, it } from "vitest";
import {
  addDeviceHours,
  alignClampToMeter,
  type CostStatementOptions,
  coachHours,
  costStatement,
  coverageWarnings,
  DELIVERY_RATE_SEEDS,
  deriveDeliveryRates,
  fillCoachGaps,
  type HourRecord,
  instantToDeviceText,
  type MeterHourFull,
  mainHouseSeries,
  overlapSummary,
  type PriceRow,
  percentOn,
  type RatesOn,
  rowOn,
  tableRates,
  toAligned,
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

const PRICES: PriceRow[] = [
  {
    plan: "tou",
    effectiveFrom: "2025-11-01",
    effectiveTo: "2026-10-31",
    prices: { off: 10, mid: 15, on: 20 },
    verified: true,
    source: "test",
  },
  {
    plan: "tiered",
    effectiveFrom: "2025-11-01",
    effectiveTo: "2026-10-31",
    prices: { tier1: 12, tier2: 14 },
    verified: true,
    source: "test",
  },
];
const RATES: RatesOn = {
  method: "table",
  label: "Table R1",
  rates: {
    deliveryFixedPerDay: 1,
    deliveryCentsPerKwh: 3,
    regulatoryCentsPerKwh: 0.5,
    lineLossShare: 0,
  },
};
const OPTS: CostStatementOptions = {
  plan: "tou",
  prices: PRICES,
  holidays: new Set(),
  ratesOn: () => RATES,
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

  it("fills gaps from the meter where it has the hour, else from the weekly pattern", () => {
    const { meter, clamp } = site(59); // Jan + Feb
    // February is mostly missing: 10 measured days of 28.
    for (let i = 31 * 24 + 10 * 24; i < clamp.length; i++)
      clamp[i] = hour(clamp[i]?.deviceText ?? "", null);
    const hours = coachHours(clamp, CLOCK, meter);
    expect(hours[0]).toMatchObject({
      local: "2026-01-01 00:00",
      source: "measured",
      meterTou: "off",
    });
    const est = fillCoachGaps(hours);
    const filled = est.filter((h) => h.source === "meter");
    expect(filled).toHaveLength(18 * 24);
    // The main house is the same shape in both months, so the estimate recovers the clamp.
    const h18 = filled.find((h) => h.local.endsWith("18:00"));
    expect(h18?.kwh).toBeCloseTo(0.2, 6);
    // A strict coverage requirement with no window leaves only the weekly pattern.
    const strict = fillCoachGaps(hours, { minCoverage: 0.9, maxWindow: 0 });
    expect(strict.filter((h) => h.source === "meter")).toHaveLength(0);
    const pat = strict.filter((h) => h.source === "pattern");
    expect(pat.length).toBeGreaterThan(0);
    for (const h of pat) {
      const hr = Number(h.local.slice(11, 13));
      expect(h.kwh).toBeCloseTo(0.2 + 0.1 * (hr % 3), 6);
    }
    // With only ±1 week, late February is too far from any measured week.
    const near = fillCoachGaps(hours, { minCoverage: 0.9, maxWindow: 0, patternWeeks: 1 });
    expect(near.some((h) => h.kwh === null)).toBe(true);
  });

  it("pattern fill needs no meter at all, and at least two samples", () => {
    const { clamp } = site(35);
    const gap = 21 * 24 + 5; // day 22, 05:00 local
    clamp[gap] = hour(clamp[gap]?.deviceText ?? "", null);
    const hours = fillCoachGaps(coachHours(clamp, CLOCK));
    expect(hours[gap]).toMatchObject({ source: "pattern", meterKwh: null });
    expect(hours[gap]?.kwh).toBeCloseTo(0.2 + 0.1 * (5 % 3), 6);
    const lonely = fillCoachGaps(coachHours(clamp.slice(gap, gap + 8), CLOCK));
    expect(lonely[0]?.kwh).toBeNull();
    expect(toAligned(hours)).toEqual([]);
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
    expect(deriveDeliveryRates(bills.slice(0, 2))).toBeNull(); // needs 3 bills
    expect(
      deriveDeliveryRates([
        { days: 1, kwh: 1, delivery: 1, regulatory: 1 },
        { days: 2, kwh: 2, delivery: 2, regulatory: 2 },
        { days: 3, kwh: 3, delivery: 3, regulatory: 3 },
      ]),
    ).toBeNull(); // days and kWh collinear
  });

  it("the fit is robust: one bad bill barely moves it", () => {
    const base = [
      [30, 900],
      [31, 1200],
      [29, 700],
      [31, 1000],
      [30, 1500],
      [28, 800],
    ].map(([days, kwh]) => ({
      days: days as number,
      kwh: kwh as number,
      delivery: 1.2 * (days as number) + 0.03 * (kwh as number) + ((kwh as number) % 7) * 0.1,
      regulatory: 0.006 * (kwh as number),
    }));
    const clean = deriveDeliveryRates(base);
    const bad = deriveDeliveryRates([
      ...base,
      { days: 30, kwh: 1000, delivery: 400, regulatory: 6 },
    ]);
    expect(clean?.deliveryFixedPerDay).toBeCloseTo(1.2, 1);
    expect(bad?.deliveryFixedPerDay).toBeCloseTo(clean?.deliveryFixedPerDay ?? 0, 0);
    expect(
      Math.abs((bad?.deliveryCentsPerKwh ?? 0) - (clean?.deliveryCentsPerKwh ?? 0)),
    ).toBeLessThan(0.5);
    expect(bad?.bills).toBe(7);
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

  it("Efergy only: every month priced the estimated way, with methods and no billed hours", () => {
    const { clamp } = site(2);
    const { rows, total } = costStatement(coachHours(clamp, CLOCK), OPTS);
    expect(rows).toHaveLength(1);
    const r = rows[0] as (typeof rows)[number];
    expect(r).toMatchObject({
      key: "2026-01",
      kwhProvenance: "measured",
      costProvenance: "estimated",
      billedShare: 0,
      billedMinusEstimateCad: null,
      methods: ["Table R1"],
      meterKwh: 0,
      kwhShare: null,
    });
    expect(r.kwh).toBeCloseTo(48 * 0.3, 6);
    // Energy at the published TOU prices (Jan 1 is a holiday-free Thursday here: no holidays set).
    let energy = 0;
    for (const h of coachHours(clamp, CLOCK)) {
      const hr = Number(h.local.slice(11, 13));
      const p =
        hr >= 7 && hr < 11 ? 0.2 : hr >= 11 && hr < 17 ? 0.15 : hr >= 17 && hr < 19 ? 0.2 : 0.1;
      energy += (h.kwh as number) * p;
    }
    expect(r.energyCad).toBeCloseTo(energy, 9);
    expect(r.deliveryCad).toBeCloseTo(r.kwh * 0.03, 9);
    expect(r.regulatoryCad).toBeCloseTo(r.kwh * 0.005, 9);
    const sub = r.energyCad + r.deliveryCad + r.regulatoryCad;
    expect(r.usageAllInCad).toBeCloseTo(sub * 0.93, 9);
    expect(r.estimateUsageAllInCad).toBeCloseTo(r.usageAllInCad, 9);
    expect(r.fixedChargeAccountCad).toBe(31);
    expect(total.usageAllInCad).toBeCloseTo(r.usageAllInCad, 9);
    // kWh share needs the meter; the fallback share stands in when given.
    const share = costStatement(coachHours(clamp, CLOCK), {
      ...OPTS,
      fixedCharge: { mode: "kwh_share" },
    });
    expect(share.rows[0]?.fixedChargeCad).toBeNull();
    expect(share.total.fixedChargeCad).toBeNull();
    const fb = costStatement(coachHours(clamp, CLOCK), {
      ...OPTS,
      fixedCharge: { mode: "kwh_share" },
      fallbackKwhShare: 0.25,
    });
    expect(fb.rows[0]?.fixedChargeCad).toBeCloseTo(31 * 0.25 * 0.93, 9);
    // Tiered plans estimate at the tier-1 price.
    const tiered = costStatement(coachHours(clamp, CLOCK), { ...OPTS, plan: "tiered" }).rows[0];
    expect(tiered?.energyCad).toBeCloseTo(r.kwh * 0.12, 9);
  });

  it("with the meter and bills: billed hours use the meter's price and the bill's rates", () => {
    const { meter, clamp } = site(10);
    const hours = coachHours(clamp, CLOCK, meter);
    const bills = [
      // Covers Jan 1–5 only: delivery 5 days × $1 + 4 ¢/kWh; regulatory 0.6 ¢/kWh.
      {
        periodStart: "2026-01-01",
        periodEnd: "2026-01-06",
        days: 5,
        kwh: 200,
        delivery: 5 + 8,
        regulatory: 1.2,
      },
    ];
    const { rows } = costStatement(hours, { ...OPTS, bills });
    const r = rows[0] as (typeof rows)[number];
    expect(r.costProvenance).toBe("estimated"); // Jan 6–10 aren't billed
    expect(r.billedShare).toBeCloseTo(0.5, 9);
    expect(r.methods).toEqual(["Bill 2026-01-01", "Table R1"]);
    expect(r.billedMinusEstimateCad).not.toBeNull();
    const byBill = costStatement(hours, { ...OPTS, by: "bill", bills }).rows;
    expect(byBill).toHaveLength(1);
    const b = byBill[0] as (typeof byBill)[number];
    expect(b.costProvenance).toBe("billed");
    expect(b.deliveryCad).toBeCloseTo(b.kwh * 0.04, 9);
    expect(b.regulatoryCad).toBeCloseTo(b.kwh * 0.006, 9);
    const meterEnergy = hours
      .filter((h) => h.local < "2026-01-06")
      .reduce(
        (s, h) => s + (h.kwh as number) * ((h.meterCostCad as number) / (h.meterKwh as number)),
        0,
      );
    expect(b.energyCad).toBeCloseTo(meterEnergy, 9);
    expect(b.kwhShare).toBeGreaterThan(0.1);
    // A bill without its delivery lines can't be used: those hours stay estimated.
    const bare = costStatement(hours, {
      ...OPTS,
      by: "bill",
      bills: [{ periodStart: "2026-01-01", periodEnd: "2026-01-06", days: 5, kwh: 200 }],
    }).rows[0];
    expect(bare?.costProvenance).toBe("estimated");
  });

  it("by bill period and date range; low coverage marks the kWh estimated", () => {
    const { meter, clamp } = site(10);
    for (let i = 0; i < 4 * 24; i++) clamp[i] = hour(clamp[i]?.deviceText ?? "", null);
    const hours = fillCoachGaps(coachHours(clamp, CLOCK, meter));
    const bills = [
      { periodStart: "2026-01-01", periodEnd: "2026-01-05", days: 4, kwh: null },
      { periodStart: "2026-01-05", periodEnd: "2026-01-20", days: 15, kwh: null },
    ];
    const { rows, total } = costStatement(hours, {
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
    expect(rows[0]?.kwhProvenance).toBe("estimated");
    expect(rows[0]?.kwhBySource.meter).toBeGreaterThan(0);
    expect(rows[1]?.kwhProvenance).toBe("measured");
    expect(total).toMatchObject({ key: "total", days: 7, from: "2026-01-02", to: "2026-01-08" });
    expect(total.kwhProvenance).toBe("estimated");
    expect(costStatement(hours, { ...OPTS, by: "bill", bills: [] }).rows).toEqual([]);
    // Dates past every price row use the nearest row and are reported.
    const late = costStatement(
      coachHours(site(2, "2026-11-01T04:00:00Z").clamp, CLOCK),
      OPTS,
    ).total;
    expect(late.unpricedDates).toContain("2026-11-01");
    expect(late.energyCad).toBeGreaterThan(0);
    expect(addDeviceHours("2026-01-01 00:00", 1)).toBe("2026-01-01 01:00");
    // Fixed charge modes.
    const half = costStatement(hours, { ...OPTS, fixedCharge: { mode: "half" } }).total;
    expect(half.fixedChargeCad).toBeCloseTo(31 * 0.5 * 0.93, 9); // the January row spans 31 days
    const pct = costStatement(hours, {
      ...OPTS,
      fixedCharge: { mode: "fixed_percent", percent: 25 },
    });
    expect(pct.total.fixedChargeCad).toBeCloseTo(31 * 0.25 * 0.93, 9);
    expect(
      costStatement(hours, { ...OPTS, fixedCharge: { mode: "none" } }).total.fixedChargeAccountCad,
    ).toBe(0);
    const kshare = costStatement(hours, { ...OPTS, fixedCharge: { mode: "kwh_share" } }).total;
    expect(kshare.fixedChargeCad).toBeGreaterThan(0);
  });
});

describe("Hydro One delivery rates table", () => {
  const seedOn = (cls: string, date: string) => {
    const hit = rowOn(
      DELIVERY_RATE_SEEDS.filter((r) => r.rateClass === cls),
      date,
    );
    if (!hit || hit.outside) throw new Error(`no ${cls} seed on ${date}`);
    return hit.row;
  };

  it("turns a row into $/day and ¢/kWh, with the DRP cap and line losses", () => {
    const ur = seedOn("UR", "2026-08-01");
    const r1 = seedOn("R1", "2026-08-01");
    const r2 = seedOn("R2", "2026-08-01");
    const u = tableRates(ur);
    expect(u?.deliveryFixedPerDay).toBeCloseTo(((42.2 + 0.42 + 0.25) * 12) / 365, 9);
    expect(u?.deliveryCentsPerKwh).toBeCloseTo(-0.55 + (1.41 + 1.0) * 1.057, 9);
    expect(u?.regulatoryCentsPerKwh).toBeCloseTo((0.47 + 0.06) * 1.057, 9);
    expect(u?.lineLossShare).toBeCloseTo(0.057, 9);
    // R1's service charge exceeds the DRP cap: the cap applies and kWh add no distribution.
    const one = tableRates(r1);
    expect(one?.deliveryFixedPerDay).toBeCloseTo(((44.47 + 0.42 + 0.25) * 12) / 365, 9);
    expect(one?.deliveryCentsPerKwh).toBeCloseTo((1.31 + 0.94) * 1.076, 9);
    expect(tableRates(r2)?.deliveryFixedPerDay).toBeCloseTo(((44.47 + 0.67) * 12) / 365, 9);
    expect(tableRates({ ...ur, lossFactor: null })).toBeNull();
    expect(tableRates({ ...ur, drpCapMonthly: 100 })?.deliveryCentsPerKwh).toBeCloseTo(
      u?.deliveryCentsPerKwh ?? 0,
      9,
    );
  });

  it("seeds 2025 and 2026 with the DRP cap that changed each July 1 (EB-2025-0133, EB-2026-0146)", () => {
    const cap = (date: string) => seedOn("R1", date).drpCapMonthly;
    expect([cap("2025-03-01"), cap("2025-09-01"), cap("2026-03-01"), cap("2026-09-01")]).toEqual([
      41.39, 42.88, 42.88, 44.47,
    ]);
    expect(seedOn("UR", "2025-03-01").drpCapMonthly).toBeNull(); // DRP: R1 and R2 only
    // 2025: riders that ended June 30 leave the distribution rate in July.
    expect(seedOn("UR", "2025-06-30").distributionCentsPerKwh).toBe(-0.3);
    expect(seedOn("UR", "2025-07-01").distributionCentsPerKwh).toBe(-0.37);
    expect(seedOn("R2", "2025-07-01").serviceChargeMonthly).toBe(83.02); // 143.96 − 0.44 − 60.50
    const dec25 = tableRates(seedOn("R1", "2025-12-15"));
    expect(dec25?.deliveryFixedPerDay).toBeCloseTo(((42.88 + 0.42 + 0.25) * 12) / 365, 9);
    expect(dec25?.regulatoryCentsPerKwh).toBeCloseTo((0.45 + 0.15) * 1.076, 9);
    // Every row has its sources and no gaps between 2025-01-01 and 2026-12-31.
    for (const cls of ["UR", "R1", "R2"]) {
      const rows = DELIVERY_RATE_SEEDS.filter((r) => r.rateClass === cls);
      expect(rows.map((r) => `${r.effectiveFrom}…${r.effectiveTo}`)).toEqual([
        "2025-01-01…2025-06-30",
        "2025-07-01…2025-12-31",
        "2026-01-01…2026-06-30",
        "2026-07-01…2026-12-31",
      ]);
      for (const r of rows)
        expect(r.verified && r.source.includes("OEB EB-20") && !!r.sourceUrl).toBe(true);
    }
  });

  it("finds the row on a date or the nearest one, and warns outside the table", () => {
    const rows = DELIVERY_RATE_SEEDS.filter((r) => r.rateClass === "R1");
    expect(rowOn(rows, "2026-06-01")?.outside).toBeNull();
    expect(rowOn(rows, "2024-12-20")?.outside).toBe("before");
    expect(rowOn(rows, "2027-01-02")?.outside).toBe("after");
    expect(rowOn([], "2026-01-01")).toBeNull();
    expect(coverageWarnings(rows, "2026-02-01", "2026-03-01", "Delivery rates (R1)")).toEqual([]);
    expect(coverageWarnings(rows, "2024-12-14", "2027-01-03", "Delivery rates (R1)")).toEqual([
      "Delivery rates (R1) before 2025-01-01 not set — check hydroone.com/rates and the OEB",
      "Delivery rates (R1) after 2026-12-31 not set — check hydroone.com/rates and the OEB",
    ]);
    expect(coverageWarnings([], "2026-01-01", "2026-01-02", "X")).toHaveLength(1);
    expect(coverageWarnings(rows, "2026-02-01", "2026-01-01", "X")).toEqual([]);
    expect(
      coverageWarnings(
        [{ effectiveFrom: "2026-01-01", effectiveTo: null }],
        "2026-01-01",
        "2030-01-01",
        "X",
      ),
    ).toEqual([]);
  });
});
