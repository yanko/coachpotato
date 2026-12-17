/** Coach-house statement on the real shared meter vs the account holder's figures (local only). */
import { expect, it } from "vitest";
import { makeApp, setupAdmin, upload } from "../helpers.ts";
import { describeReal, goldens as g, realFile } from "./goldens.ts";

const near = (a: number, b: number, tol: number, what: string) =>
  expect(Math.abs(a - b), `${what}: ${a} vs ${b}`).toBeLessThanOrEqual(tol);

describeReal("real coach house on a shared meter", () => {
  it("overlap, shares, rates, negative residuals, statement and January (clamp at UTC−4)", async () => {
    const c = g.coach;
    const tol = c.tolerance;
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    await upload(app, s, [{ name: "HH.CSV", bytes: realFile("hh") }]);
    // EFC-6: the Efergy export alone gives a full statement, every month Estimated.
    const alone = (await app.inject({ url: "/api/coach", headers: s.headers })).json();
    expect(alone.available).toBe(true);
    expect(alone.statement.rows.length).toBeGreaterThan(6);
    for (const row of alone.statement.rows) {
      expect(row.costProvenance).toBe("estimated");
      expect(row.usageAllInCad).toBeGreaterThan(0);
    }
    const gb = (await upload(app, s, [{ name: "gb.xml", bytes: realFile("espi") }])).json();
    // EFC-9: the covered months are listed as now billed.
    const nowBilled = gb.files[0].moved.filter((m: { reason: string }) => m.reason === "billed");
    expect(nowBilled.length).toBeGreaterThan(6);
    const sensors = (await app.inject({ url: "/api/sensors", headers: s.headers })).json().sensors;
    const clamp = sensors.find((x: { kind: string }) => x.kind === "ct");
    await app.inject({
      method: "POST",
      url: `/api/sensors/${clamp.id}/clock`,
      headers: s.headers,
      payload: { clockMode: "fixed_offset", clockOffsetMinutes: g.offset.bestOffsetMinutes },
    });

    const plain = (
      await app.inject({ url: "/api/coach?estimate=false", headers: s.headers })
    ).json();
    expect(plain.available).toBe(true);
    const o = plain.overlap;
    near(o.hours, c.overlapHours, tol.overlapHours, "overlap hours");
    near(o.coachKwh, c.coachKwh, c.coachKwh * tol.kwhRel, "coach kWh");
    near(o.meterKwh, c.meterKwh, c.meterKwh * tol.kwhRel, "meter kWh");
    near(o.kwhShare * 100, c.kwhSharePct, tol.sharePct, "kWh share");
    near(o.energyCostShare * 100, c.energyCostSharePct, tol.sharePct, "energy cost share");
    near(o.coachEnergyCad, c.coachEnergyCostCad, tol.energyCad, "coach energy cost");
    near(
      plain.mainHouse.negativeResidualHours,
      c.negativeResidualHoursApprox,
      tol.negativeResidualHours,
      "negative hours",
    );
    const r = plain.derivedRates;
    near(
      r.deliveryFixedPerDay,
      c.deliveryFixedPerDayCad,
      c.deliveryFixedPerDayCad * tol.rateRel,
      "fixed $/day",
    );
    near(
      r.deliveryCentsPerKwh,
      c.deliveryCentsPerKwh,
      c.deliveryCentsPerKwh * tol.rateRel,
      "delivery ¢/kWh",
    );
    near(r.regulatoryCentsPerKwh, c.regulatoryCentsPerKwh, 0.005, "regulatory ¢/kWh");
    near(r.deliveryMaxErrorCad, c.deliveryMaxErrorCad, 0.01, "max error");

    const st = c.statement;
    const est = (
      await app.inject({
        url: `/api/coach?estimate=true&from=${st.from}&to=${st.to}`,
        headers: s.headers,
      })
    ).json().statement;
    const t = est.total;
    near(t.kwh, st.coachKwh, st.coachKwh * tol.statementKwhRel, "statement kWh");
    const estKwh = t.kwhBySource.meter + t.kwhBySource.pattern;
    near(estKwh, st.estimatedKwh, st.estimatedKwh * tol.estimatedKwhRel, "estimated kWh");
    near(t.usageAllInCad, st.allInCad, tol.allInCad, "all-in $");
    for (const k of ["off", "mid", "on"] as const) {
      const p = t.byPeriod[k];
      near(p.kwh, st.byPeriod[k].kwh, st.byPeriod[k].kwh * tol.periodKwhRel, `${k} kWh`);
      near(p.allInCad, st.byPeriod[k].cad, tol.periodCad, `${k} $`);
      near((p.allInCad / p.kwh) * 100, st.byPeriod[k].allInCents, 0.05, `${k} ¢/kWh`);
    }
    const jan = est.rows.find((x: { key: string }) => x.key === "2026-01");
    near(jan.kwh, st.january.kwh, tol.januaryKwh, "Jan kWh");
    near(jan.usageAllInCad, st.january.cad, tol.januaryCad, "Jan $");
    for (const k of ["off", "mid", "on"] as const) {
      near(jan.byPeriod[k].kwh, st.january[k].kwh, tol.januaryKwh, `Jan ${k} kWh`);
      near(jan.byPeriod[k].allInCad, st.january[k].cad, tol.januaryCad, `Jan ${k} $`);
    }
    expect(jan.fixedChargeCad).toBeNull();

    // Golden (EFC-4): per bill period, the estimate for the same hours is within 3 % of billed,
    // and within 1 % over all billed periods. (Only the relative error is printed.)
    const byBill = (
      await app.inject({ url: "/api/coach?estimate=true&by=bill", headers: s.headers })
    ).json().statement;
    let worst = 0;
    let billed = 0;
    for (const row of byBill.rows) {
      // A bill period that starts before the meter export is partly estimated: skip it.
      if (row.costProvenance !== "billed") continue;
      billed++;
      const rel = Math.abs(row.billedMinusEstimateCad) / row.usageAllInCad;
      worst = Math.max(worst, rel);
      expect(rel, `bill period ${row.key}`).toBeLessThan(0.03);
    }
    expect(billed).toBeGreaterThanOrEqual(byBill.rows.length - 1);
    const totalRel = Math.abs(byBill.total.billedMinusEstimateCad) / byBill.total.usageAllInCad;
    console.log(
      `estimate vs billed: worst period ${(worst * 100).toFixed(2)} %, all periods ${(totalRel * 100).toFixed(2)} %`,
    );
    expect(totalRel).toBeLessThan(0.01);
  });
});
