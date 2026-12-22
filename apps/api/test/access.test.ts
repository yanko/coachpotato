/**
 * AUTH-3 acceptance: every route declares who may call it, and the API enforces it.
 *
 * Routes are discovered from the app (like the audit test). A route without `config.access`, or
 * one missing from EXPECTED below, fails the first test. EXPECTED is written out by hand on
 * purpose: changing a route's access means changing it here too. The second test runs the full
 * role × route matrix.
 */
import type { Access } from "@coachpotato/schema";
import Fastify, { type RouteOptions } from "fastify";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { checkAccess, PLUGIN_PUBLIC } from "../src/app.ts";
import { makeApp, PASSWORD, type Session, setupAdmin } from "./helpers.ts";

// One app for the whole file (a few hundred requests). Under a second alone; CI runs test files
// in parallel on a shared runner, so this file allows longer than Vitest's 5 s default.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

type Sample = { url: string; payload?: unknown; fresh?: boolean; noCsrf?: boolean };

/**
 * Expected access, and a request that reaches the handler without lasting damage when allowed:
 * destructive routes get invalid bodies or unknown ids (a 400/404 then proves the role passed,
 * because the role check runs before validation). `fresh` routes end the caller's session.
 */
const BAD_TOKEN = "x".repeat(43);
const EXPECTED: Record<string, { access: Access; sample: Sample }> = {
  "GET /api/health": { access: "public", sample: { url: "/api/health" } },
  "GET /api/setup": { access: "public", sample: { url: "/api/setup" } },
  "GET /api/about": { access: "viewer", sample: { url: "/api/about" } },
  "GET /api/about/notices": { access: "viewer", sample: { url: "/api/about/notices" } },
  "POST /api/setup": {
    access: "public",
    sample: { url: "/api/setup", payload: { username: "late", password: PASSWORD } },
  },
  "POST /api/auth/login": {
    access: "public",
    sample: { url: "/api/auth/login", payload: { username: "nobody", password: "wrong" } },
  },
  "POST /api/auth/logout": { access: "public", sample: { url: "/api/auth/logout", fresh: true } },
  "POST /api/auth/invite/preview": {
    access: "public",
    sample: { url: "/api/auth/invite/preview", payload: { token: BAD_TOKEN } },
  },
  "POST /api/auth/invite/accept": {
    access: "public",
    sample: { url: "/api/auth/invite/accept", payload: { token: BAD_TOKEN, password: PASSWORD } },
  },
  "POST /api/auth/reset/preview": {
    access: "public",
    sample: { url: "/api/auth/reset/preview", payload: { token: BAD_TOKEN } },
  },
  "POST /api/auth/reset": {
    access: "public",
    sample: { url: "/api/auth/reset", payload: { token: BAD_TOKEN, password: PASSWORD } },
  },
  // LOG-2: browser logs, including before sign-in. No CSRF token (sendBeacon can't send one).
  "POST /api/logs/client": {
    access: "public",
    sample: {
      url: "/api/logs/client",
      noCsrf: true,
      payload: {
        sessionId: "matrix",
        events: [{ ts: "2026-12-16T12:00:00Z", category: "app", level: "info", summary: "ping" }],
      },
    },
  },
  "POST /api/control/:command": {
    access: "control",
    sample: { url: "/api/control/backup", payload: {} },
  },

  // Any signed-in user.
  "GET /api/auth/me": { access: "viewer", sample: { url: "/api/auth/me" } },
  "POST /api/auth/password": {
    access: "viewer",
    sample: { url: "/api/auth/password", payload: { currentPassword: "", newPassword: "short" } },
  },
  "GET /api/analytics/overview": { access: "viewer", sample: { url: "/api/analytics/overview" } },
  "GET /api/analytics/hourly": { access: "viewer", sample: { url: "/api/analytics/hourly" } },
  "GET /api/analytics/daily": { access: "viewer", sample: { url: "/api/analytics/daily" } },
  "GET /api/analytics/heatmap": { access: "viewer", sample: { url: "/api/analytics/heatmap" } },
  "GET /api/analytics/costs": { access: "viewer", sample: { url: "/api/analytics/costs" } },
  "GET /api/analytics/changes": { access: "viewer", sample: { url: "/api/analytics/changes" } },
  "GET /api/analytics/meter-check": {
    access: "viewer",
    sample: { url: "/api/analytics/meter-check" },
  },
  "GET /api/quality/summary": { access: "viewer", sample: { url: "/api/quality/summary" } },
  "GET /api/quality/issues": { access: "viewer", sample: { url: "/api/quality/issues" } },
  "GET /api/sensors": { access: "viewer", sample: { url: "/api/sensors" } },
  "GET /api/conflicts": { access: "viewer", sample: { url: "/api/conflicts" } },
  "GET /api/overrides": { access: "viewer", sample: { url: "/api/overrides" } },
  "GET /api/bills": { access: "viewer", sample: { url: "/api/bills" } },
  "GET /api/coach": { access: "viewer", sample: { url: "/api/coach" } },
  "GET /api/statements": { access: "viewer", sample: { url: "/api/statements" } },
  "GET /api/statements/:id": { access: "viewer", sample: { url: "/api/statements/999999" } },
  "GET /api/statements/:id/preview": {
    access: "viewer",
    sample: { url: "/api/statements/999999/preview" },
  },
  "GET /api/statements/:id/download": {
    access: "viewer",
    sample: { url: "/api/statements/999999/download" },
  },
  "GET /api/settings": { access: "viewer", sample: { url: "/api/settings" } },
  "GET /api/tariffs": { access: "viewer", sample: { url: "/api/tariffs" } },
  "GET /api/holidays": { access: "viewer", sample: { url: "/api/holidays" } },
  "GET /api/imports": { access: "viewer", sample: { url: "/api/imports" } },
  "GET /api/imports/latest": { access: "viewer", sample: { url: "/api/imports/latest" } },
  "GET /api/inbox": { access: "viewer", sample: { url: "/api/inbox" } },
  "GET /api/export/xlsx": { access: "viewer", sample: { url: "/api/export/xlsx" } },

  // Editor: imports, overrides, sensor and tariff settings, rebuild.
  "POST /api/imports": { access: "editor", sample: { url: "/api/imports?dryRun=true" } },
  "PATCH /api/sensors/:id": {
    access: "editor",
    sample: { url: "/api/sensors/999999", payload: { name: "x" } },
  },
  "POST /api/sensors/:id/clock": {
    access: "editor",
    sample: { url: "/api/sensors/999999/clock", payload: { clockMode: "local_with_dst" } },
  },
  "PUT /api/settings/:key": {
    access: "editor",
    sample: { url: "/api/settings/plans.completeThreshold", payload: { value: "not a number" } },
  },
  "POST /api/tariffs": { access: "editor", sample: { url: "/api/tariffs", payload: {} } },
  "PATCH /api/tariffs/:id": { access: "editor", sample: { url: "/api/tariffs/1", payload: {} } },
  "POST /api/overrides": { access: "editor", sample: { url: "/api/overrides", payload: {} } },
  "POST /api/overrides/:id/revert": {
    access: "editor",
    sample: { url: "/api/overrides/999999/revert" },
  },
  "POST /api/maintenance/rebuild": {
    access: "editor",
    sample: { url: "/api/maintenance/rebuild", payload: { confirm: false } },
  },
  "POST /api/statements": {
    access: "editor",
    sample: {
      url: "/api/statements",
      payload: { kind: "month", from: "2026-01-01", to: "2026-01-31" },
    },
  },
  "PATCH /api/statements/:id": {
    access: "editor",
    sample: { url: "/api/statements/999999", payload: { from: "2026-02-01", to: "2026-02-28" } },
  },
  "DELETE /api/statements/:id": {
    access: "editor",
    sample: { url: "/api/statements/999999" },
  },
  "POST /api/statements/:id/issue": {
    access: "editor",
    sample: { url: "/api/statements/999999/issue" },
  },
  "POST /api/statements/:id/void": {
    access: "editor",
    sample: { url: "/api/statements/999999/void", payload: { reason: "test" } },
  },
  "POST /api/statements/:id/reissue": {
    access: "editor",
    sample: { url: "/api/statements/999999/reissue" },
  },

  // Admin: users, backups, restore, factory reset, audit log.
  "GET /api/audit": { access: "admin", sample: { url: "/api/audit" } },
  "GET /api/audit/verify": { access: "admin", sample: { url: "/api/audit/verify" } },
  "GET /api/audit/export.csv": { access: "admin", sample: { url: "/api/audit/export.csv" } },
  "GET /api/maintenance": { access: "admin", sample: { url: "/api/maintenance" } },
  "GET /api/maintenance/database": {
    access: "admin",
    sample: { url: "/api/maintenance/database" },
  },
  "POST /api/backups": { access: "admin", sample: { url: "/api/backups" } },
  "GET /api/backups/:name/download": {
    access: "admin",
    sample: { url: "/api/backups/nope.zip/download" },
  },
  "POST /api/backups/:name/restore": {
    access: "admin",
    sample: { url: "/api/backups/nope.zip/restore", payload: { confirm: false } },
  },
  "POST /api/backups/restore-upload": {
    access: "admin",
    sample: { url: "/api/backups/restore-upload" },
  },
  "POST /api/maintenance/factory-reset": {
    access: "admin",
    sample: { url: "/api/maintenance/factory-reset", payload: { confirm: "not the name" } },
  },
  "GET /api/maintenance/clear-data": {
    access: "admin",
    sample: { url: "/api/maintenance/clear-data" },
  },
  "POST /api/maintenance/clear-data": {
    access: "admin",
    sample: { url: "/api/maintenance/clear-data", payload: { confirm: false } },
  },
  "GET /api/maintenance/reset-all": {
    access: "admin",
    sample: { url: "/api/maintenance/reset-all" },
  },
  "POST /api/maintenance/reset-all": {
    access: "admin",
    sample: { url: "/api/maintenance/reset-all", payload: { confirm: "not the name" } },
  },
  "GET /api/users": { access: "admin", sample: { url: "/api/users" } },
  "PATCH /api/users/:id": {
    access: "admin",
    sample: { url: "/api/users/999999", payload: { role: "viewer" } },
  },
  "POST /api/users/:id/disable": { access: "admin", sample: { url: "/api/users/999999/disable" } },
  "POST /api/users/:id/enable": { access: "admin", sample: { url: "/api/users/999999/enable" } },
  "POST /api/users/:id/reset-link": {
    access: "admin",
    sample: { url: "/api/users/999999/reset-link" },
  },
  "GET /api/invites": { access: "admin", sample: { url: "/api/invites" } },
  "POST /api/invites": {
    access: "admin",
    sample: { url: "/api/invites", payload: { username: "bad name!", role: "viewer" } },
  },
  "POST /api/invites/:id/revoke": {
    access: "admin",
    sample: { url: "/api/invites/999999/revoke" },
  },
  // §4.15 rate sources (admin). Fetches answer from the saved snapshots (helpers).
  "GET /api/rates/sources": { access: "admin", sample: { url: "/api/rates/sources" } },
  "POST /api/rates/sources": {
    access: "admin",
    sample: { url: "/api/rates/sources", payload: { name: "x", url: "http://x", enabled: true } },
  },
  "PUT /api/rates/sources/:id": {
    access: "admin",
    sample: {
      url: "/api/rates/sources/999999",
      payload: { name: "x", url: "https://x.org", enabled: true },
    },
  },
  "DELETE /api/rates/sources/:id": {
    access: "admin",
    sample: { url: "/api/rates/sources/999999" },
  },
  "POST /api/rates/sources/:id/template": {
    access: "admin",
    sample: { url: "/api/rates/sources/999999/template", payload: { template: {} } },
  },
  "POST /api/rates/sources/:id/test": {
    access: "admin",
    sample: { url: "/api/rates/sources/999999/test", payload: { template: {} } },
  },
  "POST /api/rates/check": { access: "admin", sample: { url: "/api/rates/check" } },
  "POST /api/rates/apply": {
    access: "admin",
    sample: { url: "/api/rates/apply", payload: { checkId: "nope", sourceIds: [] } },
  },
  // LOG-3 (admin). The stream gets an invalid filter, so an allowed caller sees a 400 instead of
  // an endless response.
  "GET /api/logs": { access: "admin", sample: { url: "/api/logs" } },
  "GET /api/logs/export": { access: "admin", sample: { url: "/api/logs/export" } },
  "GET /api/logs/stream": { access: "admin", sample: { url: "/api/logs/stream?requestId=x" } },
  "GET /api/logs/request/:id": {
    access: "admin",
    sample: { url: "/api/logs/request/00000000-0000-4000-8000-000000000000" },
  },
};

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
type Caller = "anonymous" | "viewer" | "editor" | "admin" | "disabled" | "no-csrf";
const CALLERS: Caller[] = ["anonymous", "viewer", "editor", "admin", "disabled", "no-csrf"];
const ROLE_OF: Partial<Record<Caller, Access>> = {
  viewer: "viewer",
  editor: "editor",
  admin: "admin",
  "no-csrf": "admin",
};
const RANK: Record<string, number> = { public: -1, viewer: 0, editor: 1, admin: 2 };

let app: Awaited<ReturnType<typeof makeApp>>["app"];
let db: Awaited<ReturnType<typeof makeApp>>["db"];
let routes: RouteOptions[];
let ip = 0;
/** A distinct client address per login, so the login rate limit never interferes. */
const nextIp = () => `10.99.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;

async function invite(admin: Session, username: string, role: "viewer" | "editor") {
  const inv = await app.inject({
    method: "POST",
    url: "/api/invites",
    headers: admin.headers,
    payload: { username, role },
  });
  expect(inv.statusCode, inv.body).toBe(201);
  const acc = await app.inject({
    method: "POST",
    url: "/api/auth/invite/accept",
    remoteAddress: nextIp(),
    payload: { token: inv.json().token, password: PASSWORD },
  });
  expect(acc.statusCode, acc.body).toBe(201);
}

async function signIn(username: string): Promise<Session> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    remoteAddress: nextIp(),
    payload: { username, password: PASSWORD },
  });
  expect(res.statusCode, `${username}: ${res.body}`).toBe(200);
  const c = res.cookies.find((x) => x.name === "coachpotato_session");
  const cookie = `coachpotato_session=${c?.value}`;
  const csrf = res.json().csrfToken as string;
  return { cookie, csrf, headers: { cookie, "x-csrf-token": csrf } };
}

const USERNAME: Partial<Record<Caller, string>> = {
  viewer: "vera",
  editor: "eddie",
  admin: "admin",
  disabled: "dana",
  "no-csrf": "admin",
};

async function sessionFor(caller: Caller): Promise<Record<string, string>> {
  if (caller === "anonymous") return {};
  const name = USERNAME[caller] as string;
  if (caller === "disabled") {
    // Sign in while enabled, then disable directly in the DB and keep the session row: the
    // lookup must still refuse it (the API also deletes sessions on disable; this is the backstop).
    db.$client.prepare("UPDATE users SET disabled_at = NULL WHERE username = ?").run(name);
    const s = await signIn(name);
    db.$client
      .prepare("UPDATE users SET disabled_at = '2026-01-01T00:00:00.000Z' WHERE username = ?")
      .run(name);
    return s.headers;
  }
  const s = await signIn(name);
  return caller === "no-csrf" ? { cookie: s.cookie } : s.headers;
}

beforeAll(async () => {
  routes = [];
  ({ app, db } = await makeApp({}, (r) => routes.push(r)));
  const admin = await setupAdmin(app);
  await invite(admin, "vera", "viewer");
  await invite(admin, "eddie", "editor");
  await invite(admin, "dana", "editor");
});

describe("AUTH-3 every route declares its access", () => {
  it("discovered routes match EXPECTED, and plugin routes are the public ones", () => {
    const declared: Record<string, Access | undefined> = {};
    const plugin: string[] = [];
    for (const r of routes) {
      for (const m of [r.method].flat()) {
        if (!METHODS.includes(m)) continue;
        const access = r.config?.access;
        if (access === undefined && PLUGIN_PUBLIC(r.url)) plugin.push(`${m} ${r.url}`);
        else declared[`${m} ${r.url}`] = access;
      }
    }
    const missing = Object.entries(declared).filter(([, a]) => a === undefined);
    expect(
      missing.map(([k]) => k),
      "routes without config.access",
    ).toEqual([]);
    expect(Object.keys(declared).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const [key, e] of Object.entries(EXPECTED)) expect(declared[key], key).toBe(e.access);
    // Only the API docs are public by prefix in tests (no web dist).
    expect(plugin.every((k) => k.startsWith("GET /api/docs"))).toBe(true);
    expect(plugin.length).toBeGreaterThan(0);
  });

  it("a route without access is refused (fail closed)", async () => {
    const f = Fastify();
    f.addHook("onRequest", async (req, reply) => checkAccess(req, reply));
    f.get("/api/forgotten", async () => ({ leaked: true }));
    f.get("/api/docs/extra", async () => ({ docs: true }));
    const res = await f.inject({ url: "/api/forgotten" });
    expect(res.statusCode).toBe(500);
    expect(res.json().error).toContain("no access policy");
    expect((await f.inject({ url: "/api/docs/extra" })).statusCode).toBe(200);
  });
});

describe("AUTH-3 role × route matrix", () => {
  const refusal = (res: { statusCode: number; body: string }) => {
    let error = "";
    try {
      error = String(JSON.parse(res.body).error ?? "");
    } catch {
      // not JSON
    }
    if (res.statusCode === 401 && error === "Sign in required") return "unauthenticated";
    if (res.statusCode === 403 && /^Needs the \w+ role/.test(error)) return "forbidden";
    if (res.statusCode === 403 && /CSRF/.test(error)) return "csrf";
    if (res.statusCode === 403 && error === "Forbidden") return "control";
    return null;
  };

  function expected(caller: Caller, access: Access, method: string, noCsrf = false) {
    // CSRF is checked first, for every mutating request that carries a session.
    if (caller === "no-csrf" && method !== "GET" && !noCsrf) return "csrf";
    if (access === "control") return "control"; // no caller here has the CLI token
    if (access === "public") return null;
    const role = ROLE_OF[caller];
    if (!role) return "unauthenticated"; // anonymous, or a disabled user's leftover session
    return (RANK[role] ?? 0) >= (RANK[access] ?? 0) ? null : "forbidden";
  }

  it("every caller gets exactly what its role allows", async () => {
    const results: string[] = [];
    for (const caller of CALLERS) {
      let headers = await sessionFor(caller);
      for (const [key, { access, sample }] of Object.entries(EXPECTED)) {
        const method = key.split(" ")[0] as "GET";
        if (sample.fresh) headers = await sessionFor(caller);
        const res = await app.inject({
          method,
          url: sample.url,
          headers,
          remoteAddress: nextIp(),
          ...(sample.payload !== undefined ? { payload: sample.payload as object } : {}),
        });
        const got = refusal(res);
        const want = expected(caller, access, method, sample.noCsrf);
        if (got !== want || res.statusCode >= 500) {
          results.push(
            `${caller} ${key}: want ${want ?? "allowed"}, got ${res.statusCode} ${res.body.slice(0, 120)}`,
          );
        }
        if (sample.fresh) headers = await sessionFor(caller);
      }
    }
    expect(results).toEqual([]);
  });
});
