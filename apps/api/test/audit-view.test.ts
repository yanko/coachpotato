/** AUD-2: audit rows as sentences, with filters and keyset pagination; fast with 100k rows. */
import { describe, expect, it, vi } from "vitest";
import { auditCategory, auditOutcome, describeAudit, queryAudit } from "../src/audit-view.ts";
import { fixture, makeApp, setupAdmin, upload } from "./helpers.ts";

vi.setConfig({ testTimeout: 60_000 });

const row = (action: string, extra: Partial<Parameters<typeof describeAudit>[0]> = {}) => ({
  id: 1,
  ts: "2026-12-16T12:00:00Z",
  actorType: "user",
  actorName: "admin",
  actorRole: "admin",
  action,
  entityType: null,
  entityId: null,
  beforeJson: null,
  afterJson: null,
  statusCode: 200,
  ...extra,
});

describe("AUD-2 sentences, categories, outcomes", () => {
  it("one plain sentence per action, with the key numbers", () => {
    const users = new Map([["3", "vera"]]);
    expect(describeAudit(row("auth.login"))).toBe("admin signed in.");
    expect(
      describeAudit(
        row("auth.login_failed", {
          actorType: "anonymous",
          actorName: null,
          afterJson: '{"username":"bob"}',
          statusCode: 401,
        }),
      ),
    ).toBe("Failed sign-in for “bob”.");
    expect(
      describeAudit(
        row("user.role_change", {
          entityId: "3",
          beforeJson: '{"role":"viewer"}',
          afterJson: '{"role":"editor"}',
        }),
        users,
      ),
    ).toBe("admin changed vera's role from viewer to editor.");
    expect(
      describeAudit(
        row("setting.update", {
          entityId: "logs.retentionDays",
          beforeJson: '{"value":14}',
          afterJson: '{"value":7}',
        }),
      ),
    ).toBe("admin changed setting logs.retentionDays from 14 to 7.");
    expect(
      describeAudit(
        row("import.commit", {
          actorType: "system",
          actorName: "inbox",
          afterJson: JSON.stringify({
            filename: "HH.CSV",
            granularity: "hour",
            summary: "Added 27 hours (21.40 kWh).",
          }),
        }),
      ),
    ).toBe("The inbox imported HH.CSV (hour): Added 27 hours (21.40 kWh).");
    expect(
      describeAudit(
        row("system.start", {
          actorType: "system",
          actorName: "server",
          afterJson: '{"version":"0.3.0"}',
        }),
      ),
    ).toBe("The server started (version 0.3.0).");
    expect(
      describeAudit(
        row("request.rejected", {
          actorType: "anonymous",
          actorName: null,
          entityId: "POST /api/imports",
          statusCode: 401,
        }),
      ),
    ).toBe("Someone not signed in's request was refused with 401 (POST /api/imports).");
    expect(
      describeAudit(row("user.invite_refused", { entityType: "invite", entityId: "12" })),
    ).toBe("admin: user invite refused (invite 12).");

    expect(
      describeAudit(
        row("import.dry_run", { afterJson: '[{"filename":"HH.CSV"},{"filename":"DD.CSV"}]' }),
      ),
    ).toBe("admin previewed an import of HH.CSV, DD.CSV (nothing stored).");
    expect(
      describeAudit(row("auth.reset_preview", { actorType: "anonymous", actorName: null })),
    ).toBe("Someone not signed in opened a password-reset link.");
    expect(
      describeAudit(
        row("auth.reset_admin_password", {
          actorType: "system",
          actorName: "cli",
          entityId: "1",
          afterJson: '{"username":"yanko"}',
        }),
      ),
    ).toBe("The command line reset the password of “yanko”.");
    expect(
      describeAudit(
        row("sensor.clock.apply", { entityType: "sensor", entityId: "1" }),
        new Map(),
        new Map([["1", "Efergy 000000"]]),
      ),
    ).toBe("admin changed the clock of Efergy 000000.");
    expect(describeAudit(row("sensor.clock.apply", { entityId: "9" }))).toBe(
      "admin changed the clock of sensor #9.",
    );
    expect(auditCategory("auth.login")).toBe("sign-in");
    expect(auditCategory("override.create")).toBe("settings");
    expect(auditCategory("data.rebuild")).toBe("maintenance");
    expect(auditCategory("request.rejected")).toBe("system");
    expect(auditOutcome("user.disable_refused", 409)).toBe("refused");
    expect(auditOutcome("import.reject", null)).toBe("refused");
    expect(auditOutcome("auth.login", 200)).toBe("success");
  });

  it("API: filters by category, outcome, user, date and text; pages by id", async () => {
    const { app } = await makeApp();
    const admin = await setupAdmin(app);
    await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: "wrong password!" },
    });
    // A typed name that isn't an account.
    await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "mallory", password: "wrong password!" },
    });
    await upload(app, admin, [{ name: "DD.CSV", bytes: fixture("DD.CSV") }]);
    await app.inject({
      method: "PUT",
      url: "/api/settings/logs.maxMb",
      headers: admin.headers,
      payload: { value: 60 },
    });
    const get = async (qs: string) =>
      (await app.inject({ url: `/api/audit?${qs}`, headers: admin.headers })).json();

    const all = await get("limit=100");
    expect(all.actors).toContain("admin");
    // Failed sign-ins don't put typed names in the user filter.
    expect(all.actors).not.toContain("mallory");
    expect((await get("q=mallory")).entries[0].sentence).toBe("Failed sign-in for “mallory”.");
    expect(all.entries[0]).toMatchObject({
      action: "setting.update",
      category: "settings",
      outcome: "success",
    });
    expect(all.entries[0].sentence).toBe("admin changed setting logs.maxMb from 50 to 60.");
    expect(all.entries[0].before).toEqual({ value: 50 });

    const signIn = await get("category=sign-in");
    expect(signIn.entries.map((e: { action: string }) => e.action)).toEqual([
      "auth.login_failed",
      "auth.login_failed",
      "auth.setup_admin",
    ]);
    const refused = await get("outcome=refused");
    expect(refused.entries.map((e: { action: string }) => e.action)).toEqual([
      "auth.login_failed",
      "auth.login_failed",
    ]);
    expect((await get("category=imports")).entries[0].sentence).toMatch(
      /^admin imported DD\.CSV \(day\): Added 30 days/,
    );
    expect((await get("q=maxMb")).entries).toHaveLength(1);
    expect((await get("q=100%25")).entries).toHaveLength(0); // % is literal
    expect((await get("user=nobody")).entries).toHaveLength(0);
    // Toronto days: everything happened today.
    const today = Temporal.Now.plainDateISO("America/Toronto").toString();
    const yesterday = Temporal.Now.plainDateISO("America/Toronto").subtract({ days: 1 }).toString();
    expect((await get(`from=${today}&to=${today}`)).entries.length).toBe(all.entries.length);
    expect((await get(`to=${yesterday}`)).entries).toHaveLength(0);

    const p1 = await get("limit=2");
    const p2 = await get(`limit=2&before=${p1.next}`);
    expect(p1.entries).toHaveLength(2);
    expect(p2.actors).toBeUndefined();
    expect(p2.entries[0].id).toBeLessThan(p1.entries[1].id);
  });

  it("stays fast with 100k rows", async () => {
    const { db } = await makeApp();
    const ins = db.$client.prepare(
      `INSERT INTO audit_log (ts, actor_type, actor_name, actor_role, ip, action, entity_type, entity_id, after_json, request_id, status_code, prev_hash, hash)
       VALUES (?, 'user', ?, 'admin', '192.0.2.1', ?, 'x', ?, ?, ?, ?, ?, ?)`,
    );
    const actions = [
      "auth.login",
      "import.commit",
      "setting.update",
      "user.role_change",
      "backup.create",
      "auth.login_failed",
    ];
    db.$client.transaction(() => {
      for (let i = 0; i < 100_000; i++) {
        const action = actions[i % actions.length] as string;
        ins.run(
          new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
          i % 7 ? "admin" : "vera",
          action,
          String(i),
          `{"n":${i},"filename":"f${i}.csv"}`,
          `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          action.endsWith("failed") ? 401 : 200,
          "0".repeat(64),
          i.toString(16).padStart(64, "0"),
        );
      }
    })();
    const time = (f: Parameters<typeof queryAudit>[1]) => {
      const t = performance.now();
      const r = queryAudit(db, f);
      return { ms: performance.now() - t, n: r.entries.length };
    };
    const cases = {
      first: time({ limit: 100 }),
      deep: time({ limit: 100, before: 50_000 }),
      category: time({ limit: 100, category: "users" }),
      refused: time({ limit: 100, outcome: "refused" }),
      user: time({ limit: 100, user: "vera" }),
      text: time({ limit: 100, q: "f99999.csv" }),
      dates: time({ limit: 100, fromTs: "2026-02-01T00:00:00Z", toTs: "2026-02-02T00:00:00Z" }),
    };
    for (const [name, c] of Object.entries(cases)) {
      expect(c.ms, `${name}: ${c.ms.toFixed(1)} ms`).toBeLessThan(750);
    }
    expect(cases.text.n).toBe(1);
    expect(cases.dates.n).toBe(100);
  });
});
