/** Phase 4 API: settings, tariffs, overrides + layers, Excel export, backup/restore/rebuild/reset. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { verifyAudit } from "../src/audit.ts";
import { dbContentHash } from "../src/dbhash.ts";
import {
  CONTROL_TOKEN,
  FIXTURES,
  fixture,
  login,
  makeApp,
  multipart,
  setupAdmin,
  upload,
} from "./helpers.ts";

async function withData(files: readonly string[] = ["HH.CSV"]) {
  const ctx = await makeApp();
  const s = await setupAdmin(ctx.app);
  const up = await upload(
    ctx.app,
    s,
    files.map((name) => ({ name, bytes: fixture(name) })),
  );
  expect(up.statusCode).toBeLessThan(300);
  const call = async (method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: unknown) => {
    const r = await ctx.app.inject({
      method,
      url,
      headers: s.headers,
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return {
      status: r.statusCode,
      body: r.headers["content-type"]?.includes("json") ? r.json() : r.rawPayload,
    };
  };
  const get = async (url: string) => {
    const r = await call("GET", url);
    expect(r.status, url).toBe(200);
    return r.body;
  };
  return { ...ctx, s, call, get };
}

const actions = (db: Awaited<ReturnType<typeof makeApp>>["db"]) =>
  (
    db.$client.prepare("SELECT action FROM audit_log ORDER BY id").all() as { action: string }[]
  ).map((r) => r.action);

describe("settings and tariffs", () => {
  it("lists defaults, validates, audits and resets", async () => {
    const { call, get, db } = await withData();
    const all = (await get("/api/settings")).settings;
    expect(all["instance.name"].value).toBe("coachpotato");
    expect(all["instance.name"].isDefault).toBe(true);

    expect(
      (await call("PUT", "/api/settings/instance.name", { value: "Coach house" })).status,
    ).toBe(200);
    expect((await get("/api/settings")).settings["instance.name"]).toMatchObject({
      value: "Coach house",
      isDefault: false,
    });
    const bad = await call("PUT", "/api/settings/backup.hour", { value: 25 });
    expect(bad.status).toBe(422);
    expect((await call("PUT", "/api/settings/instance.name", { value: null })).status).toBe(200);
    expect((await get("/api/settings")).settings["instance.name"].value).toBe("coachpotato");
    expect(actions(db)).toEqual(
      expect.arrayContaining(["setting.update", "setting.reject", "setting.reset"]),
    );
  });

  it("price rows: seeded, editable, no overlaps, plan periods enforced; costs follow edits", async () => {
    const { call, get } = await withData();
    const rows = (await get("/api/tariffs")).rows as {
      id: number;
      plan: string;
      effectiveFrom: string;
      effectiveTo: string | null;
      prices: Record<string, number | null>;
      verified: boolean;
      source: string;
    }[];
    expect(rows.length).toBeGreaterThan(0);
    const tou = rows.filter((r) => r.plan === "tou");
    const current = tou.find((r) => r.effectiveFrom === "2026-11-01");
    const p = current?.prices ?? {};
    expect(Object.keys(p).sort()).toEqual(["mid", "off", "on"]);

    const overlap = await call("POST", "/api/tariffs", {
      plan: "tou",
      effectiveFrom: "2026-12-01",
      effectiveTo: null,
      prices: { off: 1, mid: 2, on: 3 },
      verified: false,
      source: "test",
    });
    expect(overlap.status).toBe(422);
    const wrongPeriods = await call("POST", "/api/tariffs", {
      plan: "ulo",
      effectiveFrom: "2099-01-01",
      effectiveTo: null,
      prices: { off: 1 },
      verified: false,
      source: "test",
    });
    expect(wrongPeriods.status).toBe(422);

    // Doubling every current TOU price doubles TOU cost.
    const before = (await get("/api/analytics/costs")).comparison.complete.tou;
    if (!current) throw new Error("no current row");
    const edit = await call("PATCH", `/api/tariffs/${current.id}`, {
      effectiveFrom: current.effectiveFrom,
      effectiveTo: current.effectiveTo,
      prices: Object.fromEntries(Object.entries(p).map(([k, v]) => [k, (v as number) * 2])),
      verified: current.verified,
      source: "test edit",
    });
    expect(edit.status).toBe(200);
    const after = (await get("/api/analytics/costs")).comparison.complete.tou;
    expect(after).toBeCloseTo(before * 2, 1);
  });

  it("holidays: OEB list with removed and extra days", async () => {
    const { call, get } = await withData();
    await call("PUT", "/api/settings/holidays.removed", { value: ["2026-12-28"] });
    await call("PUT", "/api/settings/holidays.extra", {
      value: [{ date: "2026-08-03", name: "Civic Holiday" }],
    });
    const h = (await get("/api/holidays?from=2026&to=2026")).holidays as {
      observed: string;
      source: string;
      removed: boolean;
    }[];
    expect(h.find((x) => x.observed === "2026-12-28")?.removed).toBe(true);
    expect(h.find((x) => x.source === "extra")?.observed).toBe("2026-08-03");
  });
});

describe("overrides and layers", () => {
  it("create → layer totals change → What changed? → revert; never deleted", async () => {
    const { call, get, db } = await withData();
    const base = (await get("/api/analytics/overview?layer=cleaned")).overview.totals.measuredKwh;

    // The August dropout as a real zero; a warning-free effect is reported back.
    const created = await call("POST", "/api/overrides", {
      from: "2026-08-21 00:00",
      to: "2026-09-01 23:00",
      op: "real_zero",
      value: null,
      reason: "Away in August",
    });
    expect(created.status).toBe(201);
    expect(created.body.effect.hours).toBe(288);
    expect(created.body.effect.kwhAfter).toBe(created.body.effect.kwhBefore);

    const scale = await call("POST", "/api/overrides", {
      from: "2026-01-01 00:00",
      to: "2026-01-31 23:00",
      op: "scale",
      value: 110,
      reason: "CT clamp read low",
    });
    expect(scale.status).toBe(201);

    const adj = (await get("/api/analytics/overview?layer=adjusted")).overview;
    expect(adj.totals.measuredKwh).toBeGreaterThan(base);
    // The health score is about the data and doesn't move with the layer.
    expect(adj.health).toEqual(
      (await get("/api/analytics/overview?layer=cleaned")).overview.health,
    );

    const changes = await get("/api/analytics/changes");
    expect(changes.effects).toHaveLength(2);
    expect(changes.totals.adjusted.measuredKwh - changes.totals.cleaned.measuredKwh).toBeCloseTo(
      scale.body.effect.kwhAfter - scale.body.effect.kwhBefore,
      2,
    );

    const bad = await call("POST", "/api/overrides", {
      from: "2026-01-02 00:00",
      to: "2026-01-01 00:00",
      op: "set",
      value: 1,
      reason: "backwards",
    });
    expect(bad.status).toBe(422);

    expect((await call("POST", `/api/overrides/${scale.body.id}/revert`)).status).toBe(200);
    expect((await call("POST", `/api/overrides/${scale.body.id}/revert`)).status).toBe(404);
    expect(
      (await get("/api/analytics/overview?layer=adjusted")).overview.totals.measuredKwh,
    ).toBeCloseTo(base, 2);
    const list = (await get("/api/overrides")).overrides;
    expect(list).toHaveLength(2);
    expect(list.find((o: { id: number }) => o.id === scale.body.id).revertedAt).not.toBeNull();
    expect(actions(db)).toEqual(
      expect.arrayContaining(["override.create", "override.reject", "override.revert"]),
    );
  });

  it("calibrated layer = adjusted × the sensor's calibration factor (the default layer)", async () => {
    const { call, get } = await withData();
    const sensor = (await get("/api/analytics/overview")).sensor;
    await call("PATCH", `/api/sensors/${sensor.id}`, { settings: { calibrationFactor: 1.05 } });
    const cleaned = (await get("/api/analytics/overview?layer=cleaned")).overview.totals
      .measuredKwh;
    const def = (await get("/api/analytics/overview")).overview.totals.measuredKwh;
    expect(def).toBeCloseTo(cleaned * 1.05, 1);
    // Data Health stays on the cleaned layer.
    const q = await get("/api/quality/summary");
    expect(q.overview.totals.measuredKwh).toBeCloseTo(cleaned, 2);
  });
});

describe("Excel export (ING-9)", () => {
  // A full-year workbook: slow under coverage on a 2-vCPU runner.
  it("totals in the workbook equal the API's", { timeout: 20_000 }, async () => {
    const { app, s, get } = await withData();
    const costs = (await get("/api/analytics/costs")).comparison;
    const r = await app.inject({ url: "/api/export/xlsx", headers: { cookie: s.cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-disposition"]).toMatch(
      /coachpotato-2025-12-15-to-2026-12-10-calibrated\.xlsx/,
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(new Uint8Array(r.rawPayload).buffer as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "Hourly",
      "Rates",
      "Monthly",
      "Plans",
      "Data Quality",
      "Coach-house", // EFC-6: the statement needs only the clamp
    ]);
    const hourly = wb.getWorksheet("Hourly");
    let kwh = 0;
    let cost = 0;
    hourly?.eachRow((row, i) => {
      if (i === 1 || row.getCell(9).value !== "Yes") return;
      kwh += Number(row.getCell(2).value);
      cost += Number(row.getCell(7).value);
    });
    expect(kwh).toBeCloseTo(costs.all.kwh, 1);
    expect(cost * 100).toBeCloseTo(costs.all.tou, 0); // the API reports cents
    expect(cost).toBeCloseTo(1091.65, 1);

    const ranged = await app.inject({
      url: "/api/export/xlsx?from=2026-02-01%2000:00&to=2026-01-01%2000:00",
      headers: { cookie: s.cookie },
    });
    expect(ranged.statusCode).toBe(422);
  });
});

describe("backup, restore, rebuild, factory reset", () => {
  it("backup zip has a manifest with checksums; restore brings the data back", async () => {
    const { call, get, db, config } = await withData(FIXTURES);
    await call("POST", "/api/overrides", {
      from: "2026-10-01 00:00",
      to: "2026-10-02 00:00",
      op: "set",
      value: 0.5,
      reason: "estimate",
    });
    await call("PUT", "/api/settings/instance.name", { value: "Coach house" });
    const hash = dbContentHash(db);

    const b = await call("POST", "/api/backups");
    expect(b.status).toBe(201);
    expect(b.body.filename).toMatch(/^coachpotato-coach-house-\d{8}-\d{6}-manual\.zip$/);
    const zip = unzipSync(readFileSync(join(config.configDir, "backups", b.body.filename)));
    const manifest = JSON.parse(new TextDecoder().decode(zip["manifest.json"]));
    expect(Object.keys(manifest.files)).toEqual(
      expect.arrayContaining(["coachpotato.db", "settings.json"]),
    );
    expect(Object.keys(manifest.files).filter((f) => f.startsWith("raw/"))).toHaveLength(4);
    expect(manifest.auditHead).toMatch(/^[0-9a-f]{64}$/);

    // Change things, then restore.
    await call("PUT", "/api/settings/instance.name", { value: "Changed" });
    await call("POST", "/api/overrides/1/revert");
    expect(dbContentHash(db)).not.toBe(hash);
    const r = await call("POST", `/api/backups/${b.body.filename}/restore`, { confirm: true });
    expect(r.status).toBe(200);
    expect(r.body.safetyBackup).toMatch(/pre_restore\.zip$/);
    expect(dbContentHash(db)).toBe(hash);
    expect((await get("/api/settings")).settings["instance.name"].value).toBe("Coach house");
    // The restored audit chain continues and still verifies.
    expect(verifyAudit(db).ok).toBe(true);
    expect(actions(db).at(-1)).toBe("backup.restore");

    const list = (await get("/api/maintenance")).backups as { reason: string }[];
    expect(list.map((x) => x.reason).sort()).toEqual(["manual", "pre_restore"]);
  });

  it("restore refuses damaged or foreign zips, and nothing changes", async () => {
    const { app, s, db } = await withData();
    const hash = dbContentHash(db);
    const b = (
      await app.inject({ method: "POST", url: "/api/backups", headers: s.headers })
    ).json();
    const bytes = readFileSync(join(app.ops.configDir, "backups", b.filename));
    const entries = unzipSync(bytes);
    entries["coachpotato.db"] = strToU8("not a database");
    const tampered = zipSync(entries);
    const send = (name: string, data: Uint8Array, confirm = "true") => {
      const mp = multipart([{ name, bytes: data }]);
      return app.inject({
        method: "POST",
        url: `/api/backups/restore-upload?confirm=${confirm}`,
        payload: mp.payload,
        headers: { ...mp.headers, ...s.headers },
      });
    };
    const t = await send("tampered.zip", tampered);
    expect(t.statusCode).toBe(422);
    expect(t.json().error).toMatch(/Checksum mismatch for coachpotato\.db/);
    expect((await send("x.csv", fixture("HH.CSV"))).json().error).toMatch(/isn't a zip/);
    expect((await send("y.zip", zipSync({ "a.txt": strToU8("hi") }))).json().error).toMatch(
      /manifest/,
    );
    expect((await send("ok.zip", bytes, "false")).statusCode).toBe(400);
    expect(dbContentHash(db)).toBe(hash);
    // A good upload works.
    expect((await send("ok.zip", bytes)).statusCode).toBe(200);
    expect(dbContentHash(db)).toBe(hash);
  });

  it("rebuild from raw gives an identical content hash (OPS-3)", async () => {
    const { call, db } = await withData(FIXTURES);
    await call("POST", "/api/overrides", {
      from: "2026-10-01 00:00",
      to: "2026-10-02 00:00",
      op: "exclude",
      value: null,
      reason: "test",
    });
    const hash = dbContentHash(db);
    const r = await call("POST", "/api/maintenance/rebuild", { confirm: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ files: 4, unchanged: true, hashBefore: hash, hashAfter: hash });
    expect(r.body.safetyBackup).toMatch(/pre_rebuild\.zip$/);
    expect(dbContentHash(db)).toBe(hash);
  });

  it("rebuild refuses when an archived file changed on disk", async () => {
    const { call, db, config } = await withData();
    const f = db.$client.prepare("SELECT archive_path FROM source_files").get() as {
      archive_path: string;
    };
    writeFileSync(join(config.configDir, f.archive_path), "tampered");
    const r = await call("POST", "/api/maintenance/rebuild", { confirm: true });
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/changed on disk/);
  });

  it("factory reset needs the instance name, backs up first, and returns to setup", async () => {
    const { app, call, config } = await withData();
    expect((await call("POST", "/api/maintenance/factory-reset", { confirm: "nope" })).status).toBe(
      422,
    );
    const r = await call("POST", "/api/maintenance/factory-reset", { confirm: "coachpotato" });
    expect(r.status).toBe(200);
    expect(r.body.safetyBackup).toMatch(/pre_reset\.zip$/);
    const st = await app.inject({ url: "/api/setup" });
    expect(st.json()).toMatchObject({ needsSetup: true });
    // The backup survives the reset and can bring everything back.
    const fresh = await setupAdmin(app);
    const list = (await app.inject({ url: "/api/maintenance", headers: fresh.headers })).json();
    expect(list.backups[0].filename).toBe(r.body.safetyBackup);
    expect(
      readFileSync(join(config.configDir, "backups", r.body.safetyBackup)).byteLength,
    ).toBeGreaterThan(0);
  });
});

describe("CLI control routes (OPS-5)", () => {
  it("need the token; backup and reset-admin-password work", async () => {
    const { app } = await withData();
    const noToken = await app.inject({ method: "POST", url: "/api/control/backup", payload: {} });
    expect(noToken.statusCode).toBe(403);
    const wrong = await app.inject({
      method: "POST",
      url: "/api/control/backup",
      payload: {},
      headers: { "x-coachpotato-control": "x".repeat(CONTROL_TOKEN.length) },
      remoteAddress: "127.0.0.1",
    });
    expect(wrong.statusCode).toBe(403);
    const remote = await app.inject({
      method: "POST",
      url: "/api/control/backup",
      payload: {},
      headers: { "x-coachpotato-control": CONTROL_TOKEN },
      remoteAddress: "192.0.2.20",
    });
    expect(remote.statusCode).toBe(403);
    const ok = await app.inject({
      method: "POST",
      url: "/api/control/backup",
      payload: {},
      headers: { "x-coachpotato-control": CONTROL_TOKEN },
      remoteAddress: "127.0.0.1",
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().reason).toBe("cli");

    const pw = await app.inject({
      method: "POST",
      url: "/api/control/reset-admin-password",
      payload: {},
      headers: { "x-coachpotato-control": CONTROL_TOKEN },
      remoteAddress: "127.0.0.1",
    });
    expect(pw.statusCode).toBe(200);
    const { username, password } = pw.json();
    expect(username).toBe("admin");
    await expect(login(app)).rejects.toThrow(/401/);
    await login(app, "admin", password);
  });
});
