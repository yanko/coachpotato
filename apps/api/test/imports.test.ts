import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dbContentHash } from "../src/dbhash.ts";
import { pickWinner } from "../src/ingest/derive.ts";
import { FIXTURES, fixture, makeApp, SYNTHETIC, setupAdmin, upload } from "./helpers.ts";

const files = (names: readonly string[]) => names.map((name) => ({ name, bytes: fixture(name) }));

async function importedApp() {
  const ctx = await makeApp();
  const s = await setupAdmin(ctx.app);
  for (const f of files(FIXTURES)) {
    const res = await upload(ctx.app, s, [f]);
    expect(res.json().files[0].status, f.name).toBe("imported");
  }
  return { ...ctx, s };
}

const sum = (db: Awaited<ReturnType<typeof makeApp>>["db"], where: string) =>
  (
    db.$client
      .prepare(
        `SELECT round(sum(kwh), 2) AS t FROM readings WHERE granularity = 'hour' AND ${where}`,
      )
      .get() as { t: number }
  ).t;

describe("ING-4 dry run", () => {
  it("reports the diff for HH and writes nothing", async () => {
    const { app, db } = await makeApp();
    const s = await setupAdmin(app);
    const res = await upload(app, s, files(["HH.CSV"]), "dryRun=true");
    expect(res.statusCode).toBe(200);
    const f = res.json().files[0];
    expect(f).toMatchObject({
      status: "dry_run",
      kind: "efergy_csv",
      granularity: "hour",
      sensors: ["000000"],
      range: { start: "2025-12-15 00:00", end: "2026-12-10 11:00" },
      diff: {
        rows: 8465,
        keys: 8463,
        new: 8463,
        identical: 0,
        conflicting: 0,
        duplicatesInFile: 2,
        dropoutHours: 339,
        gapHours: 189,
      },
    });
    const n = (t: string) =>
      (db.$client.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
    expect([n("source_files"), n("raw_rows"), n("readings"), n("sensors")]).toEqual([0, 0, 0, 0]);
    // dry runs are audited too
    expect(
      db.$client.prepare("SELECT action FROM audit_log ORDER BY id DESC LIMIT 1").get(),
    ).toEqual({ action: "import.dry_run" });
  });

  it("the xlsx is identical to HH Dec 1–10 once HH is in", async () => {
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    await upload(app, s, files(["HH.CSV"]));
    const f = (await upload(app, s, files([FIXTURES[3]]), "dryRun=true")).json().files[0];
    expect(f).toMatchObject({
      kind: "xlsx",
      sensors: ["000000"],
      skippedRows: 120,
      diff: { rows: 228, new: 0, identical: 228, conflicting: 0 },
    });
  });

  it("rejects an xlsx when no sensor is known, and unknown files", async () => {
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    const x = (await upload(app, s, files([FIXTURES[3]]))).json().files[0];
    expect(x.status).toBe("rejected");
    expect(x.message).toMatch(/sensor/);
    const junk = (await upload(app, s, [{ name: "notes.txt", bytes: Buffer.from("hello") }])).json()
      .files[0];
    expect(junk).toMatchObject({ status: "rejected" });
  });
});

describe("ING-5 idempotent import (acceptance: double import → identical DB hash)", () => {
  it("imports all fixtures; the DB matches the Phase 1 goldens", async () => {
    const { db } = await importedApp();
    expect(sum(db, "included = 1")).toBe(9535.56);
    expect(sum(db, "quality IN ('ok','suspect_edge','outlier','flatline','dst_ambiguous')")).toBe(
      9536.58,
    );
    const counts = db.$client
      .prepare(
        "SELECT granularity, count(*) AS n FROM readings GROUP BY granularity ORDER BY granularity",
      )
      .all();
    expect(counts).toEqual([
      { granularity: "day", n: 30 },
      { granularity: "hour", n: 8463 },
      { granularity: "month", n: 23 },
    ]);
    const issues = db.$client
      .prepare("SELECT kind, count(*) AS n FROM quality_issues GROUP BY kind ORDER BY kind")
      .all();
    expect(issues).toContainEqual({ kind: "gap", n: 1 });
    expect(issues).toContainEqual({ kind: "suspect_edge", n: 6 });
    // xlsx rows equal HH: no conflicts
    expect(db.$client.prepare("SELECT count(*) AS n FROM import_conflicts").get()).toEqual({
      n: 0,
    });
  });

  it("importing everything twice leaves the DB hash unchanged; a fresh DB gets the same hash", {
    timeout: 20_000,
  }, async () => {
    const a = await importedApp();
    const h1 = dbContentHash(a.db);
    for (const f of files(FIXTURES)) {
      const r = (await upload(a.app, a.s, [f])).json().files[0];
      expect(r.status).toBe("already_imported");
    }
    expect(dbContentHash(a.db)).toBe(h1);
    const b = await importedApp();
    expect(dbContentHash(b.db)).toBe(h1);
  });

  it("archives the raw file by SHA-256", async () => {
    const { db, config } = await importedApp();
    const f = db.$client
      .prepare("SELECT sha256, archive_path FROM source_files WHERE filename = 'HH.CSV'")
      .get() as { sha256: string; archive_path: string };
    expect(readFileSync(join(config.configDir, f.archive_path))).toEqual(fixture("HH.CSV"));
    expect(f.archive_path).toContain(f.sha256);
  });
});

describe("ING-6 conflicts", () => {
  const winner = (c: { resolved: number; rangeEnd: string; importOrder: number }[]) =>
    pickWinner(
      c.map((x, i) => ({
        ...x,
        sourceFileId: i + 1,
        kind: "efergy_csv" as const,
        values: [x.resolved],
      })),
    )[0]?.sourceFileId;

  it("prefers non-dropout, then the newer export, then the later import", () => {
    expect(
      winner([
        { resolved: 0.5, rangeEnd: "2026-01", importOrder: 1 },
        { resolved: 0, rangeEnd: "2026-12", importOrder: 2 },
      ]),
    ).toBe(1);
    expect(
      winner([
        { resolved: 0.5, rangeEnd: "2026-12", importOrder: 1 },
        { resolved: 0.7, rangeEnd: "2026-06", importOrder: 2 },
      ]),
    ).toBe(1);
    expect(
      winner([
        { resolved: 0.5, rangeEnd: "2026-12", importOrder: 1 },
        { resolved: 0.7, rangeEnd: "2026-12", importOrder: 2 },
      ]),
    ).toBe(2);
  });

  it("records every disagreement between files and keeps the policy's choice", async () => {
    const { app, db, s } = await importedApp();
    // A later export that disagrees on one hour and fills one dropout hour with 0.00.
    const csv = [
      "Timestamp,Energy_000000_kWh",
      "2026-12-09 10:00,9.99",
      "2026-12-09 11:00,0.00",
      "2026-12-10 12:00,0.50",
      "",
    ].join("\r\n");
    const res = (await upload(app, s, [{ name: "HH-later.CSV", bytes: Buffer.from(csv) }])).json()
      .files[0];
    expect(res).toMatchObject({ status: "imported", diff: { new: 1, conflicting: 2 } });
    const c = db.$client
      .prepare(
        `SELECT c.period_key, c.kept_kwh, k.filename AS kept, c.other_kwh, o.filename AS other, c.reason
           FROM import_conflicts c JOIN source_files k ON k.id = c.kept_source_file_id
           JOIN source_files o ON o.id = c.other_source_file_id ORDER BY c.period_key, o.filename`,
      )
      .all();
    const hh = (key: string) =>
      (
        db.$client
          .prepare("SELECT kwh FROM readings WHERE granularity='hour' AND period_key = ?")
          .get(key) as { kwh: number }
      ).kwh;
    const xlsx = FIXTURES[3];
    // HH and the xlsx both cover Dec 9, so the newer file disagrees with each of them at 10:00.
    expect(c).toEqual([
      {
        period_key: "2026-12-09 10:00",
        kept_kwh: 9.99,
        kept: "HH-later.CSV",
        other_kwh: 2.22,
        other: "HH.CSV",
        reason: "newer_export",
      },
      {
        period_key: "2026-12-09 10:00",
        kept_kwh: 9.99,
        kept: "HH-later.CSV",
        other_kwh: 2.22,
        other: xlsx,
        reason: "newer_export",
      },
      {
        period_key: "2026-12-09 11:00",
        kept_kwh: 2.36,
        kept: expect.any(String),
        other_kwh: 0,
        other: "HH-later.CSV",
        reason: "non_dropout",
      },
    ]);
    expect(hh("2026-12-09 10:00")).toBe(9.99);
    expect(hh("2026-12-09 11:00")).toBe(2.36);
    expect(hh("2026-12-10 12:00")).toBe(0.5);
    const conflicts = await app.inject({ url: "/api/conflicts", headers: { cookie: s.cookie } });
    expect(conflicts.json().total).toBe(3);
  });
});

describe("ING-3 Green Button and sensor settings", () => {
  it("imports synthetic ESPI as a meter sensor keyed by UTC, with cost, TOU, estimated hours and bills", async () => {
    const { app, db } = await makeApp();
    const s = await setupAdmin(app);
    const bytes = readFileSync(join(SYNTHETIC, "espi-hourly.synthetic.xml"));
    const r = (await upload(app, s, [{ name: "gb.xml", bytes }])).json().files[0];
    expect(r).toMatchObject({ status: "imported", kind: "espi_xml", sensors: ["hydro_one_meter"] });
    const rows = db.$client
      .prepare(
        "SELECT period_key, period_start_utc, kwh, source, quality, included, cost_cad, tou_code FROM readings ORDER BY period_key",
      )
      .all();
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({
      period_key: "2026-01-15T05:00:00Z",
      period_start_utc: "2026-01-15T05:00:00.000Z",
      kwh: 1.25,
      source: "hydro_one_meter",
      quality: null,
      included: null,
      cost_cad: 0.125,
      tou_code: 3,
    });
    expect(rows[4]).toMatchObject({
      kwh: 1.6,
      quality: "estimated",
      included: 1,
      cost_cad: 0.24,
      tou_code: 2,
    });

    const bills = (
      await app.inject({ method: "GET", url: "/api/bills", headers: s.headers })
    ).json().bills;
    expect(bills.map((b: { periodStart: string }) => b.periodStart)).toEqual([
      "2025-12-05",
      "2026-01-07",
    ]);
    expect(bills[0]).toMatchObject({
      days: 33,
      kwh: 900,
      totalCad: 177.63,
      amountDueCad: 150,
      equalBilling: true,
      energyCad: 105,
      allInCentsPerKwh: 19.74,
      implied: { subtotalCad: 191, residualCad: 0 },
    });
    expect(bills[0].lines).toHaveLength(16);

    // Re-importing an identical file is skipped; rebuild reproduces bills and extras exactly.
    const rb = await app.inject({
      method: "POST",
      url: "/api/maintenance/rebuild",
      headers: s.headers,
      payload: { confirm: true },
    });
    expect(rb.json()).toMatchObject({ unchanged: true });
  });

  it("refuses a customer-information file: nothing archived or stored, audit has no hash", async () => {
    const { app, db, config } = await makeApp();
    const configDir = config.configDir;
    const s = await setupAdmin(app);
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><content>
      <cust:Customer xmlns:cust="http://naesb.org/espi/customer"><cust:name>Example Person</cust:name></cust:Customer>
      </content></entry></feed>`;
    const r = (
      await upload(app, s, [{ name: "Retail_Customer.xml", bytes: Buffer.from(xml) }])
    ).json().files[0];
    expect(r).toMatchObject({ status: "rejected", sha256: "" });
    expect(r.message).toMatch(/customer-information/);
    expect(db.$client.prepare("SELECT count(*) AS n FROM source_files").get()).toEqual({ n: 0 });
    expect(existsSync(join(configDir, "raw"))).toBe(false);
    const a = db.$client
      .prepare("SELECT after_json FROM audit_log WHERE action = 'import.refuse'")
      .get() as { after_json: string };
    expect(Object.keys(JSON.parse(a.after_json)).sort()).toEqual(["filename", "reason"]);
    expect(a.after_json).not.toContain("Example Person");
  });

  it("changing clock_mode re-derives UTC instants and is audited with before/after", async () => {
    const { app, db, s } = await importedApp();
    const at = () =>
      (
        db.$client
          .prepare(
            "SELECT period_start_utc FROM readings WHERE granularity='hour' AND period_key='2026-07-01 10:00'",
          )
          .get() as { period_start_utc: string }
      ).period_start_utc;
    expect(at()).toBe("2026-07-01T15:00:00.000Z");
    const before = dbContentHash(db);
    const sensorId = (db.$client.prepare("SELECT id FROM sensors").get() as { id: number }).id;
    const res = await app.inject({
      method: "PATCH",
      url: `/api/sensors/${sensorId}`,
      headers: s.headers,
      payload: { settings: { clockMode: "local_with_dst" } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().sensor.settings.clockMode).toBe("local_with_dst");
    expect(at()).toBe("2026-07-01T14:00:00.000Z");
    const row = db.$client
      .prepare("SELECT before_json, after_json FROM audit_log WHERE action = 'sensor.update'")
      .get() as { before_json: string; after_json: string };
    expect(JSON.parse(row.before_json).settings.clockMode).toBe("device_standard_time");
    expect(JSON.parse(row.after_json).settings.clockMode).toBe("local_with_dst");
    // switching back restores the exact derived data
    await app.inject({
      method: "PATCH",
      url: `/api/sensors/${sensorId}`,
      headers: s.headers,
      payload: { settings: { clockMode: "device_standard_time" } },
    });
    expect(dbContentHash(db)).toBe(before);
    const bad = await app.inject({
      method: "PATCH",
      url: `/api/sensors/${sensorId}`,
      headers: s.headers,
      payload: { settings: { edgeFactor: -1 } },
    });
    expect(bad.statusCode).toBe(400);
  });
});
