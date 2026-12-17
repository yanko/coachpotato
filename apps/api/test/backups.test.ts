/**
 * OPS-1 nightly runs as the Backups card shows them (v0.6.1): where backups go, the second copy,
 * and the last nightly attempt, failures included (audited once a day, retried until it works).
 */
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { lastNightlyRun, runNightly } from "../src/ops/index.ts";
import { fixture, makeApp, setupAdmin, tempDir, upload } from "./helpers.ts";

const at = (iso: string) => Temporal.ZonedDateTime.from(`${iso}[America/Toronto]`);

describe("nightly backups: status, failures, second copy", () => {
  it("runs once a day after the hour, records the run, and the card shows it", async () => {
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    expect(runNightly(app.ops, at("2026-12-16T02:59"))).toBeNull(); // before backup.hour (3)
    const run = runNightly(app.ops, at("2026-12-16T03:04"));
    expect(run).toMatchObject({ ok: true, error: null, copyError: null });
    expect(run?.filename).toMatch(/-nightly\.zip$/);
    expect(lastNightlyRun(app.ops)).toEqual(run);
    // Today's nightly exists (by the backup's own timestamp): nothing more today.
    expect(runNightly(app.ops)).toBeNull();

    const m = (await app.inject({ url: "/api/maintenance", headers: s.headers })).json();
    expect(m.info.backupsDir).toBe(join(app.ops.configDir, "backups"));
    expect(m.info.backupCopyDir).toBeNull();
    expect(m.info.nightly.lastRun).toEqual(run);
  });

  it("a failure is recorded and audited once per day; a failed second copy keeps the backup", async () => {
    const copyParent = tempDir();
    writeFileSync(join(copyParent, "a-file"), "");
    const { app, db } = await makeApp({ backupCopyDir: join(copyParent, "a-file", "copies") });
    await setupAdmin(app);
    // An unreadable raw file makes the backup itself fail.
    const raw = join(app.ops.configDir, "raw");
    mkdirSync(raw, { recursive: true });
    writeFileSync(join(raw, "locked.csv"), "x");
    chmodSync(join(raw, "locked.csv"), 0o000);
    const failed = () =>
      (
        db.$client
          .prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'backup.nightly_failed'")
          .get() as { n: number }
      ).n;
    try {
      const first = runNightly(app.ops, at("2026-12-16T03:00"));
      expect(first).toMatchObject({ ok: false, filename: null });
      expect(first?.error).toMatch(/EACCES|permission/i);
      runNightly(app.ops, at("2026-12-16T03:05")); // retried, not audited again
      expect(failed()).toBe(1);
      expect(lastNightlyRun(app.ops)?.at).toBe("2026-12-16T08:05:00Z");
      runNightly(app.ops, at("2026-12-17T03:00")); // a new day: audited again
      expect(failed()).toBe(2);
    } finally {
      chmodSync(join(raw, "locked.csv"), 0o600);
    }
    // Fixed: the backup works; the second copy's failure is kept with it.
    const ok = runNightly(app.ops, at("2026-12-17T03:05"));
    expect(ok).toMatchObject({ ok: true, error: null });
    expect(ok?.copyError).toMatch(/ENOTDIR|EEXIST|not a directory/i);
    const audit = db.$client
      .prepare("SELECT after_json FROM audit_log WHERE action = 'backup.create' ORDER BY id DESC")
      .get() as { after_json: string };
    expect(JSON.parse(audit.after_json)).toMatchObject({
      copiedTo: null,
      copyError: ok?.copyError,
    });
  });

  it("off: no run", async () => {
    const { app, db } = await makeApp();
    db.$client
      .prepare("INSERT INTO settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)")
      .run("backup.nightly", "false", new Date().toISOString(), "test");
    expect(runNightly(app.ops, at("2026-12-16T04:00"))).toBeNull();
    expect(lastNightlyRun(app.ops)).toBeNull();
  });
});

describe("Download database (.sqlite)", () => {
  it("without credentials by default; a full copy on request; both audited; admin only", async () => {
    const { app, db } = await makeApp();
    const s = await setupAdmin(app);
    await upload(app, s, [{ name: "HH.CSV", bytes: fixture("HH.CSV") }]);
    // An open invite and reset link, so there are token hashes to blank.
    const inv = await app.inject({
      method: "POST",
      url: "/api/invites",
      headers: s.headers,
      payload: { username: "guest", role: "viewer" },
    });
    expect(inv.statusCode).toBeLessThan(300);

    const open = (bytes: Buffer) => {
      const f = join(tempDir(), "copy.sqlite");
      writeFileSync(f, bytes);
      const d = new Database(f, { readonly: true });
      const one = (sql: string) => d.prepare(sql).get() as Record<string, unknown>;
      const r = {
        integrity: one("PRAGMA integrity_check").integrity_check,
        hashes: d
          .prepare("SELECT password_hash FROM users")
          .all()
          .map((x) => (x as { password_hash: string }).password_hash),
        sessions: one("SELECT count(*) AS n FROM sessions").n,
        invites: d
          .prepare("SELECT token_hash FROM invites")
          .all()
          .map((x) => (x as { token_hash: string }).token_hash),
        readings: one("SELECT count(*) AS n FROM readings").n,
        audit: one("SELECT count(*) AS n FROM audit_log").n as number,
      };
      d.close();
      return r;
    };
    const live = {
      hash: (
        db.$client.prepare("SELECT password_hash FROM users").get() as { password_hash: string }
      ).password_hash,
      readings: (db.$client.prepare("SELECT count(*) AS n FROM readings").get() as { n: number }).n,
    };

    const safe = await app.inject({ url: "/api/maintenance/database", headers: s.headers });
    expect(safe.statusCode).toBe(200);
    expect(safe.headers["content-type"]).toBe("application/vnd.sqlite3");
    expect(safe.headers["content-disposition"]).toMatch(
      /^attachment; filename="coachpotato-\d{8}-\d{6}\.sqlite"$/,
    );
    const a = open(safe.rawPayload);
    expect(a).toMatchObject({
      integrity: "ok",
      hashes: [""],
      sessions: 0,
      readings: live.readings,
    });
    expect(a.invites).toEqual([expect.stringMatching(/^redacted-\d+$/)]);
    // The old hash isn't left anywhere in the file (free pages included).
    expect(safe.rawPayload.includes(Buffer.from(live.hash))).toBe(false);

    const full = await app.inject({
      url: "/api/maintenance/database?copy=full",
      headers: s.headers,
    });
    expect(full.headers["content-disposition"]).toMatch(/-full\.sqlite"$/);
    const b = open(full.rawPayload);
    expect(b).toMatchObject({ integrity: "ok", hashes: [live.hash], readings: live.readings });
    expect(b.sessions).toBeGreaterThan(0);

    const rows = db.$client
      .prepare(
        "SELECT actor_name, after_json FROM audit_log WHERE action = 'database.download' ORDER BY id",
      )
      .all() as { actor_name: string; after_json: string }[];
    expect(rows.map((r) => JSON.parse(r.after_json).copy)).toEqual(["without credentials", "full"]);
    expect(
      (await app.inject({ url: "/api/maintenance/database?copy=everything", headers: s.headers }))
        .statusCode,
    ).toBe(400);
    // The working copies are gone.
    expect(readdirSync(join(app.ops.configDir, "tmp"))).toEqual([]);
  });
});
