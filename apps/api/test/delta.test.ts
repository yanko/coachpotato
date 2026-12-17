/**
 * ING-10 through the API, on the synthetic rolling-window pair (two consecutive daily exports of
 * sensor 000000): the dry run says what will be added, the commit what was, and the hours the
 * newer export no longer contains stay stored.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_DIR, makeApp, setupAdmin, upload } from "./helpers.ts";

const day = (d: string, f: string) => ({
  name: `${f}.CSV`,
  bytes: readFileSync(join(FIXTURE_DIR, "rolling", d, `${f}.CSV`)),
});
const keys = (d: string) =>
  new Set(
    readFileSync(join(FIXTURE_DIR, "rolling", d, "HH.CSV"), "latin1")
      .split(/\r?\n/)
      .slice(1)
      .map((l) => l.split(",")[0]?.replaceAll('"', "").trim())
      .filter(Boolean),
  );

describe("ING-10 import delta (rolling window)", () => {
  it("day 2 adds the new hours, keeps the dropped ones; MM already imported; 0 conflicts", async () => {
    const { app, db } = await makeApp();
    const s = await setupAdmin(app);
    for (const f of ["HH", "DD", "MM"]) {
      expect((await upload(app, s, [day("day1", f)])).json().files[0].status).toBe("imported");
    }
    const k1 = keys("day1");
    const k2 = keys("day2");
    const added = [...k2].filter((k) => !k1.has(k));
    const dropped = [...k1].filter((k) => !k2.has(k));
    expect([added.length, dropped.length]).toEqual([27, 24]);

    // Dry run: an estimate, nothing written.
    const pre = (
      await upload(
        app,
        s,
        ["HH", "DD", "MM"].map((f) => day("day2", f)),
        "dryRun=true",
      )
    ).json().files;
    expect(pre[0].delta[0]).toMatchObject({ new: 27, conflictsAdded: 0, preview: true });
    expect(pre[0].summary).toMatch(/^Will add 27 hours \([\d.]+ kWh\);/);
    expect(pre[1].delta[0]).toMatchObject({ new: 1, unchanged: 29 });
    expect(pre[2].status).toBe("already_imported");

    const res = (
      await upload(
        app,
        s,
        ["HH", "DD", "MM"].map((f) => day("day2", f)),
      )
    ).json().files;
    const hh = res[0];
    expect(hh.status).toBe("imported");
    expect(hh.delta[0]).toMatchObject({
      sensor: "000000",
      granularity: "hour",
      new: 27,
      changed: 0,
      removed: 0,
      unchanged: k1.size,
      conflictsAdded: 0,
      rangeAfter: { start: "2025-12-14 00:00", end: "2026-12-11 14:00" },
    });
    expect(hh.delta[0].kwhAdded).toBeCloseTo(pre[0].delta[0].kwhAdded, 3);
    expect(hh.summary).toMatch(
      /^Added 27 hours \([\d.]+ kWh\); [\d,]+ earlier hours unchanged; no new conflicts; data now runs through 2026-12-11 14:00\. Moved: Dec 2026 coach kWh: [\d,.]+ measured → [\d,.]+ measured \(new clamp readings\); Dec 2026 coach cost: \$[\d,.]+ estimated → \$[\d,.]+ estimated \(new clamp readings\)\.$/,
    );
    // EFC-9: the month the new hours fall in moved, and says why.
    expect(
      hh.moved.map((m: { month: string; figure: string; reason: string }) => [
        m.month,
        m.figure,
        m.reason,
      ]),
    ).toEqual([
      ["2026-12", "coach kWh", "new readings"],
      ["2026-12", "coach cost", "new readings"],
    ]);
    expect(res[1].delta[0]).toMatchObject({ new: 1, granularity: "day" });
    expect(res[2].status).toBe("already_imported");

    const q = (sql: string, ...a: unknown[]) => db.$client.prepare(sql).get(...a) as { n: number };
    const hourKeys = `SELECT count(*) AS n FROM readings r JOIN sensors s ON s.id = r.sensor_id
      WHERE s.external_id = '000000' AND r.granularity = 'hour'`;
    expect(q(hourKeys).n).toBe(k1.size + 27);
    const placeholders = dropped.map(() => "?").join(",");
    expect(q(`${hourKeys} AND r.period_key IN (${placeholders})`, ...dropped).n).toBe(24);
    expect(q("SELECT count(*) AS n FROM import_conflicts").n).toBe(0);

    // The audit row carries the delta.
    const audit = db.$client
      .prepare(
        "SELECT after_json FROM audit_log WHERE action = 'import.commit' ORDER BY id DESC LIMIT 2",
      )
      .all() as { after_json: string }[];
    const after = audit.map((a) => JSON.parse(a.after_json));
    expect(after.find((a) => a.granularity === "hour").summary).toBe(hh.summary);
    expect(after.find((a) => a.granularity === "hour").delta[0].new).toBe(27);

    // Dashboard "Data through".
    const ov = (
      await app.inject({ method: "GET", url: "/api/analytics/overview", headers: s.headers })
    ).json();
    expect(ov.dataThrough.clamp).toMatchObject({ key: "2026-12-11 14:00" });
    expect(ov.dataThrough.meter).toBeNull();
    expect(ov.dataThrough.lastImport.filename).toBe("DD.CSV");
  });
});
