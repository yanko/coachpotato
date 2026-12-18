/**
 * SPEC §4.14 (Efergy-first costing) through the API: imports list the months they moved
 * (EFC-9), and the two clean slates preview, back up, wipe and audit (EFC-11).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixture, makeApp, setupAdmin, upload } from "./helpers.ts";

interface Moved {
  month: string;
  figure: string;
  beforeKind: string;
  afterKind: string;
  reason: string;
  text: string;
}

async function efergyThenClock() {
  const t = await makeApp();
  const s = await setupAdmin(t.app);
  const get = async (url: string) => (await t.app.inject({ url, headers: s.headers })).json();
  const call = async (method: "GET" | "POST" | "PUT", url: string, payload?: unknown) => {
    const r = await t.app.inject({ method, url, headers: s.headers, payload: payload as object });
    return { status: r.statusCode, body: r.json() };
  };
  await upload(t.app, s, [{ name: "HH.CSV", bytes: fixture("HH.CSV") }]);
  const clamp = (await get("/api/sensors")).sensors.find((x: { kind: string }) => x.kind === "ct");
  await call("POST", `/api/sensors/${clamp.id}/clock`, {
    clockMode: "fixed_offset",
    clockOffsetMinutes: -240,
  });
  return { ...t, s, get, call, clamp };
}

describe("EFC-9 an import lists the months it moved", () => {
  it("adding the Green Button switches covered months to Billed and says so", {
    timeout: 20_000,
  }, async () => {
    const { app, s, get, db } = await efergyThenClock();
    const before = (await get("/api/coach")).statement.rows;
    expect(before.every((r: { costProvenance: string }) => r.costProvenance === "estimated")).toBe(
      true,
    );

    const up = await upload(app, s, [
      { name: "gb.xml", bytes: fixture("green-button.synthetic.xml") },
    ]);
    const f = up.json().files[0];
    const moved = f.moved as Moved[];
    // The four billed months moved from Estimated to Billed …
    expect(
      moved.filter((m) => m.reason === "billed").map((m) => [m.month, m.beforeKind, m.afterKind]),
    ).toEqual([
      ["2026-01", "estimated", "billed"],
      ["2026-02", "estimated", "billed"],
      ["2026-03", "estimated", "billed"],
      ["2026-04", "estimated", "billed"],
    ]);
    // … and the others because the rates are now fitted to the four bills.
    const others = moved.filter((m) => m.reason !== "billed");
    expect(others.length).toBeGreaterThan(0);
    for (const m of others) expect(m.text).toMatch(/\(rates now: Fit to 4 bills\)$/);
    expect(f.summary).toMatch(
      /Moved: Dec 2025 coach cost: \$[\d.]+ estimated → \$[\d.]+ estimated/,
    );
    expect(f.summary).toContain("Jan 2026 coach cost:");

    // The same list is in the audit row.
    const row = db.$client
      .prepare("SELECT after_json FROM audit_log WHERE action = 'import.commit' ORDER BY id DESC")
      .get() as { after_json: string };
    expect(JSON.parse(row.after_json).moved).toEqual(moved);

    // Nothing else changed silently: every month that differs now is in the list.
    const after = (await get("/api/coach")).statement.rows;
    const changed = after
      .filter((a: { key: string; totalCad: number; costProvenance: string }) => {
        const b = before.find((x: { key: string }) => x.key === a.key);
        return (
          b && (Math.abs(b.totalCad - a.totalCad) >= 0.005 || b.costProvenance !== a.costProvenance)
        );
      })
      .map((a: { key: string }) => a.key);
    expect(moved.filter((m) => m.figure === "coach cost").map((m) => m.month)).toEqual(changed);
  });
});

describe("EFC-11 clean slates", () => {
  it("clear data keeps the settings and lists what goes and what stays", {
    timeout: 20_000,
  }, async () => {
    const { get, call, config } = await efergyThenClock();
    await call("PUT", "/api/settings/coach.gapEstimation", { value: true });
    await call("PUT", "/api/settings/delivery.rateClass", { value: "R2" });

    const p = await get("/api/maintenance/clear-data");
    expect(p.deleted.files).toBe(1);
    expect(p.deleted.readings).toBeGreaterThan(0);
    const kept = Object.fromEntries(
      p.kept.map((k: { label: string; value: string }) => [k.label, k.value]),
    );
    expect(kept).toMatchObject({
      "Clock: Efergy 000000": "UTC−04:00 all year",
      "Clamp gaps": "Estimate",
      "Rate class": "R2",
      Users: "1",
    });

    expect((await call("POST", "/api/maintenance/clear-data", { confirm: false })).status).toBe(
      400,
    );
    const r = await call("POST", "/api/maintenance/clear-data", { confirm: true });
    expect(r.status).toBe(200);
    expect(r.body.safetyBackup).toMatch(/^coachpotato-.*-pre-clear-data\.zip$/);
    expect(existsSync(join(config.configDir, "backups", r.body.safetyBackup))).toBe(true);
    expect(existsSync(join(config.configDir, "raw"))).toBe(false);

    const after = await get("/api/maintenance/clear-data");
    expect(after.deleted).toEqual({
      files: 0,
      readings: 0,
      rawRows: 0,
      bills: 0,
      conflicts: 0,
      qualityIssues: 0,
      overrides: 0,
      statementDrafts: 0,
    });
    // Settings and the sensor (with its clock) stay; a re-import uses them.
    const set = (await get("/api/settings")).settings;
    expect(set["coach.gapEstimation"].value).toBe(true);
    expect(set["delivery.rateClass"].value).toBe("R2");
    expect((await get("/api/sensors")).sensors[0].settings).toMatchObject({
      clockMode: "fixed_offset",
      clockOffsetMinutes: -240,
    });
    const audit = (await get("/api/audit?category=maintenance")).entries[0];
    expect(audit.action).toBe("system.clear_data");
    const labels = (xs: { label: string }[]) => xs.map((x) => x.label);
    expect(labels(audit.after.kept)).toEqual(labels(p.kept));
    expect(audit.sentence).toContain(r.body.safetyBackup);
    expect((await get("/api/maintenance")).backups[0]).toMatchObject({
      filename: r.body.safetyBackup,
      reason: "pre_clear_data",
    });
  });

  it("reset everything lists current → default and needs the instance name", {
    timeout: 20_000,
  }, async () => {
    const { get, call } = await efergyThenClock();
    await call("PUT", "/api/settings/coach.gapEstimation", { value: true });
    await call("PUT", "/api/settings/logs.retentionDays", { value: 30 });

    const p = await get("/api/maintenance/reset-all");
    expect(p.instanceName).toBe("coachpotato");
    expect(p.deleted).toMatchObject({ files: 1, sensors: 1 });
    expect(p.reverted).toEqual(
      expect.arrayContaining([
        {
          label: "Clock: Efergy 000000",
          current: "UTC−04:00 all year",
          default: expect.any(String),
        },
        { label: "Clamp gaps", current: "Estimate", default: "Leave out" },
        { label: "Log retention", current: "30 days", default: expect.stringMatching(/days$/) },
      ]),
    );
    expect(p.kept.map((k: { label: string }) => k.label)).toEqual(["Users", "Audit log"]);

    const wrong = await call("POST", "/api/maintenance/reset-all", { confirm: "nope" });
    expect(wrong.status).toBe(422);
    const r = await call("POST", "/api/maintenance/reset-all", { confirm: "coachpotato" });
    expect(r.status).toBe(200);
    expect(r.body.safetyBackup).toMatch(/-pre-reset-all\.zip$/);
    expect((await get("/api/sensors")).sensors).toEqual([]);
    const settings = Object.values((await get("/api/settings")).settings) as {
      isDefault: boolean;
    }[];
    expect(settings.every((x) => x.isDefault)).toBe(true);
    // Users and the audit log stay: we're still signed in.
    const audit = (await get("/api/audit?category=maintenance")).entries[0];
    expect(audit.action).toBe("system.reset_all");
    expect(audit.after.reverted).toEqual(p.reverted);
  });

  it("a fresh instance previews empty lists", async () => {
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    const p = (await app.inject({ url: "/api/maintenance/reset-all", headers: s.headers })).json();
    expect(p.reverted).toEqual([]);
  });
});
