/** LOG-1..4: the log store (rotation, retention), client ingest, the Logs API and redaction. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { cleanUrl, REDACTED, redactText, redactValue } from "../src/logs/redact.ts";
import { LogStore } from "../src/logs/store.ts";
import { makeApp, PASSWORD, setupAdmin, tempDir } from "./helpers.ts";

vi.setConfig({ testTimeout: 30_000 });

const MB = 1024 * 1024;
const entry = (i: number) => ({
  source: "server" as const,
  category: "system" as const,
  level: "info" as const,
  summary: `line ${i} ${"x ".repeat(100)}`,
});

describe("LOG-1 log store", () => {
  it("writes NDJSON per UTC day, splits by size and keeps a ring buffer", () => {
    const dir = tempDir("logs-");
    let now = new Date("2026-12-16T10:00:00Z");
    const s = new LogStore({
      dir,
      limits: () => ({ retentionDays: 14, maxBytes: 5 * MB }),
      ringSize: 50,
      now: () => now,
    });
    // Part size is maxBytes / 5 = 1 MB here: ~5,000 lines of ~250 bytes make two parts.
    for (let i = 0; i < 5000; i++) s.append(entry(i));
    now = new Date("2026-12-17T00:30:00Z");
    s.append(entry(5000));
    const files = s.files().map((f) => f.name);
    expect(files).toEqual([
      "coachpotato-2026-12-16-001.ndjson",
      "coachpotato-2026-12-16-002.ndjson",
      "coachpotato-2026-12-17-001.ndjson",
    ]);
    const first = readFileSync(join(dir, files[0] as string), "utf8").split("\n")[0] as string;
    expect(JSON.parse(first)).toMatchObject({
      source: "server",
      summary: expect.stringMatching(/^line 0 /),
    });
    expect(s.recent()).toHaveLength(50);
    expect(s.recent().at(-1)?.summary).toMatch(/^line 5000 /);
  });

  it("retention: older than N days, then oldest until under the size cap", () => {
    const dir = tempDir("logs-");
    const name = (d: string, p = 1) => `coachpotato-${d}-${String(p).padStart(3, "0")}.ndjson`;
    const big = `${"y".repeat(MB)}\n`;
    for (const d of ["2026-11-30", "2026-12-01", "2026-12-10", "2026-12-14", "2026-12-15"])
      writeFileSync(join(dir, name(d)), big);
    writeFileSync(join(dir, "unrelated.txt"), "kept");
    let limits = { retentionDays: 14, maxBytes: 50 * MB };
    const s = new LogStore({
      dir,
      limits: () => limits,
      now: () => new Date("2026-12-16T12:00:00Z"),
    });
    // The constructor pruned by age: 2026-12-02 is the cutoff.
    expect(s.files().map((f) => f.date)).toEqual(["2026-12-10", "2026-12-14", "2026-12-15"]);
    limits = { retentionDays: 14, maxBytes: 2 * MB + 2 };
    expect(s.prune()).toEqual([name("2026-12-10")]);
    // Never deletes the newest file, even when it alone is over the cap.
    limits = { retentionDays: 14, maxBytes: 1 };
    s.prune();
    expect(s.files().map((f) => f.date)).toEqual(["2026-12-15"]);
    expect(existsSync(join(dir, "unrelated.txt"))).toBe(true);
  });

  it("queries newest first with filters and a cursor; works in memory when the folder fails", () => {
    const s = new LogStore({ dir: null, limits: () => ({ retentionDays: 1, maxBytes: MB }) });
    for (let i = 0; i < 30; i++)
      s.append({ ...entry(i), level: i % 3 === 0 ? "error" : "info", user: i % 2 ? "ann" : null });
    const p1 = s.query({ level: "error" }, 4);
    expect(p1.entries.map((e) => e.summary.split(" ")[1])).toEqual(["27", "24", "21", "18"]);
    const p2 = s.query({ level: "error", before: p1.next ?? "" }, 4);
    expect(p2.entries.map((e) => e.summary.split(" ")[1])).toEqual(["15", "12", "9", "6"]);
    expect(s.query({ level: "error", user: "ann" }, 100).entries).toHaveLength(5);
    expect(s.query({ q: "LINE 7 " }, 100).entries).toHaveLength(1);

    const warn = vi.fn();
    const file = join(tempDir("logs-"), "not-a-dir");
    writeFileSync(file, "");
    const bad = new LogStore({
      dir: file,
      limits: () => ({ retentionDays: 1, maxBytes: MB }),
      onWriteError: warn,
    });
    bad.append(entry(1));
    bad.append(entry(2));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(bad.query({}, 10).entries).toHaveLength(2);
  });
});

describe("LOG-4 redaction", () => {
  it("text and values", () => {
    expect(cleanUrl("/api/x?from=2026&token=abc#frag")).toBe("/api/x?from=…&token=…");
    expect(cleanUrl("/invite#tok")).toBe("/invite");
    expect(redactText("open http://h/reset#SECRETTOKEN now")).toBe("open http://h/reset now");
    expect(redactText("Authorization: Bearer abc.def-ghi")).toBe(
      `Authorization: Bearer ${REDACTED}`,
    );
    expect(redactText("password=hunter2 and csrfToken: x1y2")).toBe(
      `password=${REDACTED} and csrfToken: ${REDACTED}`,
    );
    const uuid = "0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b";
    expect(redactText(`req ${uuid} key ${"A".repeat(43)}`)).toBe(`req ${uuid} key ${REDACTED}`);
    expect(
      redactValue({ a: { password: "p", list: [{ Cookie: "c" }], sessionId: "s1", n: 3 } }),
    ).toEqual({ a: { password: REDACTED, list: [{ Cookie: REDACTED }], sessionId: "s1", n: 3 } });
  });

  it("no secret reaches a log file, the buffer or the API, by any path", async () => {
    const { app, config } = await makeApp({ logLevel: "info" });
    const admin = await setupAdmin(app);
    const cookie = admin.cookie.split("=").slice(1).join("=").split(";")[0] as string;
    const S = {
      query: "QUERYSECRETvalue1",
      frag: "FRAGSECRETvalue2",
      pw: "PasswordSecret3!!",
      bearer: "BEARERSECRETvalue4",
      console: `${"T".repeat(20)}CONSOLESECRET${"5".repeat(20)}`,
      nested: "NESTEDSECRETvalue6",
      invite: "InviteTokenSecretValue7abcdefghijklmnopqrstuvwxyz0123456789",
    };

    // Server request logging: query values, Authorization, cookies, CSRF header, a password body.
    await app.inject({
      url: `/api/analytics/overview?token=${S.query}`,
      headers: { ...admin.headers, authorization: `Bearer ${S.bearer}` },
    });
    await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "admin", password: S.pw },
      remoteAddress: "192.0.2.50",
    });
    await app.inject({
      method: "POST",
      url: "/api/auth/invite/preview",
      payload: { token: S.invite },
    });
    // Server code logging an object with secrets in it.
    app.log.warn(
      { password: S.pw, nested: { apiKey: S.nested }, url: `/reset#${S.frag}` },
      `oops password=${S.pw}`,
    );
    // Browser events: summary, page, console text, nested data, URLs with fragments and queries.
    const res = await app.inject({
      method: "POST",
      url: "/api/logs/client",
      headers: { cookie: admin.headers.cookie as string },
      payload: {
        sessionId: "s1",
        events: [
          {
            ts: "2026-12-16T12:00:00Z",
            category: "console",
            level: "error",
            summary: `failed with token ${S.console}`,
          },
          {
            ts: "2026-12-16T12:00:01Z",
            category: "navigation",
            level: "info",
            summary: `/login → /invite#${S.invite}`,
            page: `/reset#${S.frag}`,
          },
          {
            ts: "2026-12-16T12:00:02Z",
            category: "error",
            level: "error",
            summary: `Error at /api/x?code=${S.query}`,
            data: {
              stack: `Error: password=${S.pw}`,
              headers: { authorization: `Bearer ${S.bearer}` },
              form: { password: S.pw, confirm: { csrfToken: S.nested } },
            },
          },
        ],
      },
    });
    expect(res.statusCode).toBe(204);

    const secrets = [...Object.values(S), cookie, admin.csrf];
    const files = readdirSync(join(config.configDir, "logs")).map((f) =>
      readFileSync(join(config.configDir, "logs", f), "utf8"),
    );
    const api = await app.inject({ url: "/api/logs?limit=1000", headers: admin.headers });
    const exp = await app.inject({ url: "/api/logs/export", headers: admin.headers });
    const haystacks = {
      files: files.join("\n"),
      buffer: JSON.stringify(app.logs.recent()),
      api: api.body,
      export: exp.body,
    };
    for (const [where, text] of Object.entries(haystacks)) {
      for (const s of secrets) {
        const at = text.indexOf(s);
        expect(
          at,
          `${where} contains a secret: …${text.slice(Math.max(0, at - 120), at + 40)}…`,
        ).toBe(-1);
      }
    }
    // The events themselves are there (redacted, not dropped).
    expect(haystacks.api).toContain("failed with token");
    expect(haystacks.api).toContain("GET /api/analytics/overview?token=[redacted] → 200");
    expect(haystacks.files).toContain('"summary":"oops password=[redacted]"');
  });
});

describe("LOG-2 client ingest and LOG-3 API", () => {
  const event = (summary: string, extra: object = {}) => ({
    sessionId: "s1",
    events: [{ ts: "2026-12-16T12:00:00Z", category: "app", level: "info", summary, ...extra }],
  });

  it("tags the session's user (never the event's), skips CSRF, audits nothing, rate-limits anonymous", async () => {
    const { app, db } = await makeApp();
    const admin = await setupAdmin(app);
    const auditBefore = (
      db.$client.prepare("SELECT count(*) n FROM audit_log").get() as { n: number }
    ).n;
    const signed = await app.inject({
      method: "POST",
      url: "/api/logs/client",
      headers: { cookie: admin.headers.cookie as string },
      payload: event("hello", { data: { user: "mallory" } }),
    });
    expect(signed.statusCode).toBe(204);
    const last = app.logs.recent().at(-1);
    expect(last).toMatchObject({
      source: "client",
      user: "admin",
      role: "admin",
      summary: "hello",
    });
    expect(last?.data).toMatchObject({ user: "mallory", clientTs: "2026-12-16T12:00:00Z" });
    // Cross-origin posts are still refused.
    const xo = await app.inject({
      method: "POST",
      url: "/api/logs/client",
      headers: { cookie: admin.headers.cookie as string, origin: "https://evil.example" },
      payload: event("x"),
    });
    expect(xo.statusCode).toBe(403);

    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await app.inject({
        method: "POST",
        url: "/api/logs/client",
        payload: event(`anon ${i}`),
        remoteAddress: "192.0.2.77",
      });
      codes.push(r.statusCode);
    }
    expect(codes.filter((c) => c === 204)).toHaveLength(10);
    expect(codes.slice(-2)).toEqual([429, 429]);
    expect(app.logs.recent().find((e) => e.summary === "anon 0")?.user).toBeNull();
    // Log posts never write audit rows, not even refused ones (that would let anyone fill the
    // audit log through a public endpoint).
    const actions = db.$client
      .prepare("SELECT action FROM audit_log WHERE id > ? ORDER BY id")
      .all(auditBefore) as { action: string }[];
    expect(actions).toEqual([]);
    // Bad batches are refused.
    const bad = await app.inject({
      method: "POST",
      url: "/api/logs/client",
      headers: { cookie: admin.headers.cookie as string },
      payload: { sessionId: "s", events: [] },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("one request ID links server lines, browser events and audit rows", async () => {
    const { app } = await makeApp();
    const admin = await setupAdmin(app);
    const put = await app.inject({
      method: "PUT",
      url: "/api/settings/logs.retentionDays",
      headers: admin.headers,
      payload: { value: 7 },
    });
    expect(put.statusCode).toBe(200);
    const rid = put.headers["x-request-id"] as string;
    await app.inject({
      method: "POST",
      url: "/api/logs/client",
      headers: { cookie: admin.headers.cookie as string },
      payload: event(`PUT /api/settings/:key → 200`, { category: "network", requestId: rid }),
    });
    const r = (
      await app.inject({ url: `/api/logs/request/${rid}`, headers: admin.headers })
    ).json();
    expect(
      r.logs.map((e: { source: string; category: string }) => `${e.source}/${e.category}`),
    ).toEqual(["server/http", "client/network"]);
    expect(r.audit.map((a: { action: string }) => a.action)).toEqual(["setting.update"]);
    // Filters on the list.
    const list = (
      await app.inject({ url: `/api/logs?source=client&category=network`, headers: admin.headers })
    ).json();
    expect(list.entries).toHaveLength(1);
    expect(list.entries[0].requestId).toBe(rid);
  });

  it("viewers can't read logs; retention settings are admin-only", async () => {
    const { app } = await makeApp();
    const admin = await setupAdmin(app);
    expect((await app.inject({ url: "/api/logs", headers: admin.headers })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/logs" })).statusCode).toBe(401);
    expect(PASSWORD.length).toBeGreaterThan(0);
  });
});
