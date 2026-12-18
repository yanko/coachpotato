import type { RouteOptions } from "fastify";
import { describe, expect, it, vi } from "vitest";
import { GENESIS, verifyAudit, writeAudit } from "../src/audit.ts";
import { openDb } from "../src/db/index.ts";
import { auditRowsFor, fixture, makeApp, multipart, PASSWORD, setupAdmin } from "./helpers.ts";

// The route-coverage test drives every mutating route through one app (a few hundred requests).
// It takes under a second alone, but CI runs test files in parallel on a shared runner, where it
// passed 5 s on three main pushes. The longer limit applies to this file only.
vi.setConfig({ testTimeout: 30_000 });

const sys = { type: "system" as const, name: "test" };

function seed(n = 5) {
  const db = openDb(":memory:");
  for (let i = 0; i < n; i++) writeAudit(db, { actor: sys, action: `test.${i}`, after: { i } });
  return db;
}

describe("AUD-1 hash chain", () => {
  it("chains from genesis and verifies", () => {
    const db = seed();
    const rows = db.$client.prepare("SELECT prev_hash, hash FROM audit_log ORDER BY id").all() as {
      prev_hash: string;
      hash: string;
    }[];
    expect(rows[0]?.prev_hash).toBe(GENESIS);
    for (let i = 1; i < rows.length; i++) expect(rows[i]?.prev_hash).toBe(rows[i - 1]?.hash);
    expect(verifyAudit(db)).toEqual({ ok: true, rows: 5, headHash: rows.at(-1)?.hash });
  });

  it("SQLite refuses UPDATE and DELETE on audit_log", () => {
    const db = seed();
    expect(() =>
      db.$client.prepare("UPDATE audit_log SET action = 'x' WHERE id = 2").run(),
    ).toThrow(/append-only/);
    expect(() => db.$client.prepare("DELETE FROM audit_log WHERE id = 2").run()).toThrow(
      /append-only/,
    );
  });

  it("detects an edited row (tampering that bypasses the triggers)", () => {
    const db = seed();
    db.$client.exec("DROP TRIGGER audit_log_no_update");
    db.$client.prepare(`UPDATE audit_log SET after_json = '{"i":99}' WHERE id = 3`).run();
    expect(verifyAudit(db)).toMatchObject({
      ok: false,
      brokenAt: { id: 3, reason: "hash_mismatch" },
    });
  });

  it("detects a row edited together with its own hash (breaks the next link)", () => {
    const db = seed();
    db.$client.exec("DROP TRIGGER audit_log_no_update");
    db.$client.prepare("UPDATE audit_log SET hash = ? WHERE id = 3").run("f".repeat(64));
    expect(verifyAudit(db)).toMatchObject({
      ok: false,
      brokenAt: { id: 3, reason: "hash_mismatch" },
    });
  });

  it("detects a deleted row", () => {
    const db = seed();
    db.$client.exec("DROP TRIGGER audit_log_no_delete");
    db.$client.prepare("DELETE FROM audit_log WHERE id = 2").run();
    expect(verifyAudit(db)).toMatchObject({
      ok: false,
      brokenAt: { id: 3, reason: "chain_break" },
    });
  });

  it("verify and CSV export over the API", async () => {
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    const v = await app.inject({ url: "/api/audit/verify", headers: { cookie: s.cookie } });
    // rates.source.seed + tariff.seed + auth.setup
    expect(v.json()).toMatchObject({ ok: true, rows: 3 });
    const csv = await app.inject({ url: "/api/audit/export.csv", headers: { cookie: s.cookie } });
    expect(csv.headers["content-type"]).toContain("text/csv");
    const lines = csv.body.trim().split("\r\n");
    expect(lines[0]).toMatch(/^id,ts,actor_type|^id,ts,actorType/);
    expect(lines).toHaveLength(4); // header + 3 rows
    expect(lines[3]).toContain("auth.setup_admin");
    const list = await app.inject({ url: "/api/audit?limit=10", headers: { cookie: s.cookie } });
    expect(list.json().entries[0].action).toBe("auth.setup_admin");
  });
});

/**
 * Acceptance: every mutating endpoint writes an audit row. Routes are discovered from the app,
 * so a new mutating route fails this test until it has a sample request here.
 */
describe("AUD-1 every mutating endpoint is audited", () => {
  const SAMPLES: Record<
    string,
    (ctx: { sensorId: number }) => { url: string; payload?: unknown; multipart?: boolean }
  > = {
    "POST /api/setup": () => ({
      url: "/api/setup",
      payload: { username: "second", password: PASSWORD },
    }),
    "POST /api/auth/login": () => ({
      url: "/api/auth/login",
      payload: { username: "admin", password: PASSWORD },
    }),
    "POST /api/auth/logout": () => ({ url: "/api/auth/logout" }),
    "POST /api/auth/password": () => ({
      url: "/api/auth/password",
      payload: { currentPassword: PASSWORD, newPassword: PASSWORD },
    }),
    "POST /api/imports": () => ({ url: "/api/imports?dryRun=true", multipart: true }),
    "PATCH /api/sensors/:id": ({ sensorId }) => ({
      url: `/api/sensors/${sensorId}`,
      payload: { name: "Coach house" },
    }),
    "POST /api/sensors/:id/clock": ({ sensorId }) => ({
      url: `/api/sensors/${sensorId}/clock`,
      payload: { clockMode: "device_standard_time" },
    }),
    "PUT /api/settings/:key": () => ({
      url: "/api/settings/plans.completeThreshold",
      payload: { value: 0.9 },
    }),
    "POST /api/tariffs": () => ({
      url: "/api/tariffs",
      payload: {
        plan: "tou",
        effectiveFrom: "2099-01-01",
        effectiveTo: null,
        prices: { off: null, mid: null, on: null },
        verified: false,
        source: "test",
      },
    }),
    "PATCH /api/tariffs/:id": () => ({
      url: "/api/tariffs/999999",
      payload: {
        effectiveFrom: "2099-01-01",
        effectiveTo: null,
        prices: {},
        verified: false,
        source: "x",
      },
    }),
    "POST /api/overrides": () => ({
      url: "/api/overrides",
      payload: {
        from: "2026-10-01 00:00",
        to: "2026-10-01 05:00",
        op: "real_zero",
        value: null,
        reason: "away",
      },
    }),
    "POST /api/overrides/:id/revert": () => ({ url: "/api/overrides/1/revert" }),
    "POST /api/backups": () => ({ url: "/api/backups" }),
    "POST /api/backups/:name/restore": () => ({
      url: "/api/backups/nope.zip/restore",
      payload: { confirm: true },
    }),
    "POST /api/backups/restore-upload": () => ({ url: "/api/backups/restore-upload" }),
    "POST /api/maintenance/rebuild": () => ({
      url: "/api/maintenance/rebuild",
      payload: { confirm: true },
    }),
    "POST /api/maintenance/factory-reset": () => ({
      url: "/api/maintenance/factory-reset",
      payload: { confirm: "not the name" },
    }),
    "POST /api/maintenance/clear-data": () => ({
      url: "/api/maintenance/clear-data",
      payload: { confirm: false },
    }),
    "POST /api/maintenance/reset-all": () => ({
      url: "/api/maintenance/reset-all",
      payload: { confirm: "not the name" },
    }),
    "POST /api/rates/sources": () => ({
      url: "/api/rates/sources",
      payload: { name: "x", url: "https://example.org/", enabled: false, template: {} },
    }),
    "PUT /api/rates/sources/:id": () => ({
      url: "/api/rates/sources/999999",
      payload: { name: "x", url: "https://example.org/", enabled: false },
    }),
    "DELETE /api/rates/sources/:id": () => ({ url: "/api/rates/sources/999999" }),
    "POST /api/rates/sources/:id/template": () => ({
      url: "/api/rates/sources/999999/template",
      payload: { template: {} },
    }),
    "POST /api/rates/sources/:id/test": () => ({
      url: "/api/rates/sources/999999/test",
      payload: { template: {} },
    }),
    "POST /api/rates/check": () => ({ url: "/api/rates/check" }),
    "POST /api/rates/apply": () => ({
      url: "/api/rates/apply",
      payload: { checkId: "00000000-0000-4000-8000-000000000000", sourceIds: [1] },
    }),
    "POST /api/control/:command": () => ({ url: "/api/control/backup", payload: {} }),
    "POST /api/invites": () => ({
      url: "/api/invites",
      payload: { username: "newcomer", role: "viewer" },
    }),
    "POST /api/invites/:id/revoke": () => ({ url: "/api/invites/1/revoke" }),
    "PATCH /api/users/:id": () => ({ url: "/api/users/1", payload: { role: "admin" } }),
    "POST /api/users/:id/disable": () => ({ url: "/api/users/1/disable" }), // last admin: refused
    "POST /api/users/:id/enable": () => ({ url: "/api/users/1/enable" }),
    "POST /api/users/:id/reset-link": () => ({ url: "/api/users/1/reset-link" }),
    "POST /api/auth/invite/preview": () => ({
      url: "/api/auth/invite/preview",
      payload: { token: "x".repeat(43) },
    }),
    "POST /api/auth/invite/accept": () => ({
      url: "/api/auth/invite/accept",
      payload: { token: "x".repeat(43), password: PASSWORD },
    }),
    "POST /api/auth/reset/preview": () => ({
      url: "/api/auth/reset/preview",
      payload: { token: "x".repeat(43) },
    }),
    "POST /api/auth/reset": () => ({
      url: "/api/auth/reset",
      payload: { token: "x".repeat(43), password: PASSWORD },
    }),
    "POST /api/statements": () => ({
      url: "/api/statements",
      payload: { kind: "month", from: "2026-01-01", to: "2026-01-31" },
    }),
    "PATCH /api/statements/:id": () => ({
      url: "/api/statements/999999",
      payload: { from: "2026-02-01", to: "2026-02-28" },
    }),
    "DELETE /api/statements/:id": () => ({ url: "/api/statements/999999" }),
    "POST /api/statements/:id/issue": () => ({ url: "/api/statements/999999/issue" }),
    "POST /api/statements/:id/void": () => ({
      url: "/api/statements/999999/void",
      payload: { reason: "test void" },
    }),
    "POST /api/statements/:id/reissue": () => ({ url: "/api/statements/999999/reissue" }),
  };

  it("covers every route, signed in and not", async () => {
    const routes: RouteOptions[] = [];
    const { app, db } = await makeApp({}, (r) => routes.push(r));
    const mutating = routes.flatMap((r) =>
      (Array.isArray(r.method) ? r.method : [r.method])
        .filter((m) => ["POST", "PUT", "PATCH", "DELETE"].includes(m))
        .map((m) => `${m} ${r.url}`),
    );
    // Routes that change no data and write no audit row, each with its reason.
    const NOT_AUDITED: Record<string, string> = {
      "POST /api/logs/client": "browser log ingest: disposable logs, not a data change (LOG-2)",
    };
    for (const key of Object.keys(NOT_AUDITED)) {
      const [m, url] = key.split(" ");
      const r = routes.find((x) => x.url === url && [x.method].flat().includes(m as string));
      expect(r?.config?.audit, key).toBe(false);
    }
    expect(mutating.filter((k) => !(k in NOT_AUDITED)).sort()).toEqual(Object.keys(SAMPLES).sort());

    const admin = await setupAdmin(app);
    const mp = multipart([{ name: "HH.CSV", bytes: fixture("HH.CSV") }]);
    await app.inject({
      method: "POST",
      url: "/api/imports?dryRun=false",
      payload: mp.payload,
      headers: { ...mp.headers, ...admin.headers },
    });
    const sensorId = (db.$client.prepare("SELECT id FROM sensors").get() as { id: number }).id;

    let session: Awaited<ReturnType<typeof setupAdmin>> | undefined;
    for (const key of mutating.filter((k) => !k.includes("/api/logs/client"))) {
      const method = key.split(" ")[0] as "POST" | "PATCH";
      const sample = SAMPLES[key]?.({ sensorId });
      if (!sample) throw new Error(`no sample for ${key}`);
      const body = sample.multipart
        ? multipart([{ name: "DD.CSV", bytes: fixture("DD.CSV") }])
        : undefined;
      for (const signedIn of [false, true]) {
        // Logout and password change end sessions; otherwise one login serves (rate limit).
        if (signedIn && !session) session = await (await import("./helpers.ts")).login(app);
        const s = signedIn ? session : undefined;
        if (signedIn && /logout|password/.test(key)) session = undefined;
        const res = await app.inject({
          method,
          url: sample.url,
          payload: body ? body.payload : (sample.payload as object | undefined),
          headers: { ...(body?.headers ?? {}), ...(s?.headers ?? {}) },
        });
        const rid = res.headers["x-request-id"] as string;
        const rows = auditRowsFor(db, rid);
        expect(rows.length, `${key} signedIn=${signedIn} → ${res.statusCode}`).toBeGreaterThan(0);
        expect(
          rows.map((r) => r.action),
          key,
        ).not.toContain("request.unaudited");
      }
    }
    expect(verifyAudit(db).ok).toBe(true);
  });
});
