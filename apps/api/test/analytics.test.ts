import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixture, makeApp, setupAdmin, tempDir, upload } from "./helpers.ts";

async function withData() {
  const ctx = await makeApp();
  const s = await setupAdmin(ctx.app);
  await upload(ctx.app, s, [{ name: "HH.CSV", bytes: fixture("HH.CSV") }]);
  const get = async (url: string) => {
    const r = await ctx.app.inject({ url, headers: { cookie: s.cookie } });
    expect(r.statusCode, url).toBe(200);
    return r.json();
  };
  return { ...ctx, s, get };
}

describe("analytics endpoints", () => {
  it("empty state before any import", async () => {
    const { app } = await makeApp();
    const s = await setupAdmin(app);
    const r = await app.inject({ url: "/api/analytics/overview", headers: { cookie: s.cookie } });
    expect(r.json()).toEqual({ sensor: null });
    const bad = await app.inject({
      url: "/api/analytics/daily?sensor=99",
      headers: { cookie: s.cookie },
    });
    expect(bad.statusCode).toBe(404);
  });

  it("overview: coverage, health and problem groups", async () => {
    const { get } = await withData();
    const o = await get("/api/analytics/overview");
    expect(o.sensor.externalId).toBe("000000");
    expect(o.overview.totals.coverage).toBeCloseTo(0.9387, 4);
    expect(o.overview.health).toEqual({
      score: 92.7,
      grade: "fair",
      problemGroups: ["gap", "dropout", "duplicate"],
    });
    expect(o.issueGroups.map((g: { kind: string }) => g.kind)).toEqual([
      "dropout",
      "duplicate",
      "gap",
      "suspect_edge",
    ]);
    expect(o.lastHourlyReading).toBe("2026-12-10 11:00");
    expect(o.costs.cheapest).toBe("tou");
  });

  it("hourly defaults to the last 14 days; daily, heatmap, costs, quality summary", async () => {
    const { get } = await withData();
    const h = await get("/api/analytics/hourly");
    expect(h.points).toHaveLength(14 * 24);
    expect(h.to).toBe("2026-12-10 11:00");
    const gap = await get("/api/analytics/hourly?from=2026-03-09%2000:00&to=2026-03-18%2000:00");
    expect(gap.bands.some((b: { kind: string }) => b.kind === "gap")).toBe(true);
    expect((await get("/api/analytics/daily")).days).toHaveLength(361);
    expect((await get("/api/analytics/heatmap")).cells).toHaveLength(8652);
    const c = await get("/api/analytics/costs?basis=measured&prices=current");
    expect(c.comparison.months.length).toBeGreaterThan(10);
    const hist = await get("/api/analytics/costs?prices=historical");
    expect(hist.comparison.pricesAsOf).toBeNull();
    const q = await get("/api/quality/summary");
    expect(q.issues.filter((i: { kind: string }) => i.kind === "suspect_edge")).toHaveLength(6);
    expect(q.days).toHaveLength(361);
  });
});

describe("inbox status", () => {
  it("disabled without an inbox, lists pending and recent logs with one", async () => {
    const off = await makeApp();
    const s1 = await setupAdmin(off.app);
    expect(
      (await off.app.inject({ url: "/api/inbox", headers: { cookie: s1.cookie } })).json(),
    ).toMatchObject({ enabled: false });

    const dir = tempDir("coachpotato-inbox-");
    mkdirSync(join(dir, "processed"));
    mkdirSync(join(dir, "failed"));
    writeFileSync(join(dir, "waiting.csv"), "x");
    writeFileSync(
      join(dir, "processed", "HH.CSV.log"),
      JSON.stringify({
        file: "HH.CSV",
        at: "2026-12-14T12-00",
        ok: true,
        result: { status: "imported" },
      }),
    );
    writeFileSync(join(dir, "failed", "bad.txt.log"), "not json");
    const on = await makeApp({ inboxDir: dir });
    const s2 = await setupAdmin(on.app);
    const r = (await on.app.inject({ url: "/api/inbox", headers: { cookie: s2.cookie } })).json();
    expect(r.enabled).toBe(true);
    expect(r.pending).toEqual(["waiting.csv"]);
    expect(r.recent).toHaveLength(2);
    expect(r.recent.find((x: { file: string }) => x.file === "HH.CSV")).toMatchObject({
      ok: true,
      status: "imported",
    });
    expect(r.recent.find((x: { file: string }) => x.file === "bad.txt")).toMatchObject({
      ok: false,
      error: "Unreadable log",
    });
  });
});

describe("web app serving", () => {
  it("serves index.html for client routes, JSON 404 for unknown API paths", async () => {
    const dist = tempDir("coachpotato-web-");
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>Coach Potato</title>");
    const { app } = await makeApp({ webDist: dist });
    const page = await app.inject("/usage");
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("<title>Coach Potato</title>");
    const api = await app.inject("/api/nope");
    expect(api.statusCode).toBe(404);
    expect(api.json()).toEqual({ error: "Not found" });
  });

  // v0.1.0 regression: over plain HTTP on a LAN address, `upgrade-insecure-requests` made the
  // browser fetch every asset over https, leaving a blank page (browsers exempt localhost).
  it("sends no upgrade-insecure-requests and no HSTS (plain HTTP on a LAN address)", async () => {
    const dist = tempDir("coachpotato-web-");
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>Coach Potato</title>");
    const { app } = await makeApp({ webDist: dist });
    for (const url of ["/", "/usage", "/api/health", "/api/docs/static/index.html"]) {
      const r = await app.inject({ url, headers: { host: "192.0.2.10:8080" } });
      const csp = String(r.headers["content-security-policy"] ?? "");
      expect(csp, url).not.toMatch(/upgrade-insecure-requests/);
      expect(r.headers["strict-transport-security"], url).toBeUndefined();
    }
    const page = await app.inject("/");
    // The rest of the policy is still there.
    expect(page.headers["content-security-policy"]).toMatch(/default-src 'self'/);
    expect(page.headers["content-security-policy"]).toMatch(/script-src 'self'/);
  });
});
