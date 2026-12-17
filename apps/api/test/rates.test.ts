/** SPEC §4.15: rate sources, the fetch guard, Test, Check and Apply. No test touches the network. */
import { RATE_SOURCE_SEEDS, type RateTemplate } from "@coachpotato/core";
import { describe, expect, it } from "vitest";
import { verifyAudit } from "../src/audit.ts";
import {
  type Address,
  addressProblem,
  type FetchOptions,
  fixtureFetch,
  type RateResponse,
  safeFetch,
} from "../src/rates/fetch.ts";
import { locate, locateHtml } from "../src/rates/locate.ts";
import { parseInWorker } from "../src/rates/sandbox.ts";
import { makeApp, RATE_FIXTURES, setupAdmin } from "./helpers.ts";

const PUBLIC: Address = { address: "93.184.215.14", family: 4 };
const html = (body: string): RateResponse => ({
  status: 200,
  contentType: "text/html",
  body: Buffer.from(body),
});

/** A fake network: host → addresses, URL → response. */
function fake(
  dns: Record<string, string[]>,
  pages: Record<string, RateResponse | ((signal: AbortSignal) => Promise<RateResponse>)>,
): FetchOptions & { seen: { url: string; to: string }[] } {
  const seen: { url: string; to: string }[] = [];
  return {
    seen,
    resolve: async (h) => {
      const a = dns[h];
      if (!a) throw new Error("ENOTFOUND");
      return a.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
    },
    transport: async (url, to, { signal }) => {
      seen.push({ url: url.href, to: to.address });
      const p = pages[url.href];
      if (!p) return { status: 404, contentType: "text/plain", body: Buffer.from("") };
      return typeof p === "function" ? p(signal) : p;
    },
  };
}

describe("RS-5 fetch guard", () => {
  it("classifies addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.5.4",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "::",
      "fe80::1",
      "fd00::1",
      "::ffff:127.0.0.1",
      "::ffff:10.1.2.3",
    ])
      expect(addressProblem(ip), ip).toMatch(/private|reserved/);
    expect(addressProblem("93.184.215.14")).toBeNull();
    expect(addressProblem("2606:4700::1111")).toBeNull();
    expect(addressProblem("not-an-ip")).toMatch(/isn't an IP/);
  });

  it("refuses http, credentials, other ports and private IP literals before connecting", async () => {
    const net = fake({}, {});
    await expect(safeFetch("http://www.example.org/", net)).rejects.toThrow(/only https/);
    await expect(safeFetch("https://user:pw@www.example.org/", net)).rejects.toThrow(
      /user name or password/,
    );
    await expect(safeFetch("https://www.example.org:8443/", net)).rejects.toThrow(
      /standard https port/,
    );
    await expect(safeFetch("https://127.0.0.1/", net)).rejects.toThrow(/127\.0\.0\.1 is a private/);
    await expect(safeFetch("https://[::1]/", net)).rejects.toThrow(/::1 is a private/);
    await expect(safeFetch("not a url", net)).rejects.toThrow(/isn't a web address/);
    expect(net.seen).toEqual([]);
  });

  it("refuses a host that resolves to a private address (any of its addresses)", async () => {
    const net = fake({ "rates.example": ["93.184.215.14", "10.1.2.3"] }, {});
    await expect(safeFetch("https://rates.example/", net)).rejects.toThrow(
      /10\.1\.2\.3 is a private/,
    );
    await expect(safeFetch("https://missing.example/", net)).rejects.toThrow(/couldn't be found/);
    expect(net.seen).toEqual([]);
  });

  it("checks every redirect hop: private address, http, too many", async () => {
    const redirect = (to: string): RateResponse => ({
      status: 302,
      location: to,
      contentType: "",
      body: Buffer.from(""),
    });
    const net = fake(
      { "rates.example": [PUBLIC.address], "intranet.example": ["172.16.1.20"] },
      {
        "https://rates.example/a": redirect("https://intranet.example/admin"),
        "https://rates.example/b": redirect("http://rates.example/c"),
        "https://rates.example/loop": redirect("/loop"),
        "https://rates.example/ok": redirect("/final"),
        "https://rates.example/final": html("<p>hello</p>"),
      },
    );
    await expect(safeFetch("https://rates.example/a", net)).rejects.toThrow(
      /172\.16\.1\.20 is a private.*after a redirect/,
    );
    await expect(safeFetch("https://rates.example/b", net)).rejects.toThrow(/only https/);
    await expect(safeFetch("https://rates.example/loop", net)).rejects.toThrow(
      /too many redirects/,
    );
    const ok = await safeFetch("https://rates.example/ok", net);
    expect(ok.url).toBe("https://rates.example/final");
    expect(ok.body.toString()).toBe("<p>hello</p>");
    // The connection went to the checked address, never to the intranet one.
    expect(net.seen.every((s) => s.to === PUBLIC.address)).toBe(true);
  });

  it("reports HTTP errors, transport errors and the time limit", async () => {
    const net = fake(
      { "rates.example": [PUBLIC.address] },
      {
        "https://rates.example/slow": (signal) =>
          new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(new Error("aborted"))),
          ),
        "https://rates.example/boom": async () => {
          throw new Error("ECONNRESET");
        },
      },
    );
    await expect(safeFetch("https://rates.example/missing", net)).rejects.toThrow(/HTTP 404/);
    await expect(safeFetch("https://rates.example/boom", net)).rejects.toThrow(/ECONNRESET/);
    await expect(
      safeFetch("https://rates.example/slow", { ...net, timeoutMs: 50 }),
    ).rejects.toThrow(/time limit/);
  });

  it("refuses localhost through the real resolver, without connecting", async () => {
    await expect(safeFetch("https://localhost/")).rejects.toThrow(/private|loopback/);
  });
});

describe("RS-2 locating", () => {
  const tou = RATE_SOURCE_SEEDS[0]?.template as RateTemplate;

  it("reads a value whose footnote link touches it", () => {
    const page = `<p>set by the OEB for May 1, 2031</p><p>Time-of-Use (TOU)</p><table>
      <tr><th>Period</th><th>Prices</th></tr>
      <tr><td>Off-Peak</td><td>8.1<span><a>1</a></span></td></tr>
      <tr><td>Mid-Peak</td><td>12.1<a>2</a></td></tr>
      <tr><td>On-Peak</td><td>16.1</td></tr></table>`;
    const doc = locateHtml(
      { ...tou, blocks: [tou.blocks[0] as RateTemplate["blocks"][number]] },
      page,
    );
    expect(doc.blocks[0]?.cells?.[1]).toEqual(["Off-Peak", "8.1 1"]);
    expect(doc.blocks[0]?.text).toMatch(/Time-of-Use \(TOU\)$/);
  });

  it("reports a missing table and an invalid selector", () => {
    const missing = locateHtml(tou, "<p>nothing here</p>");
    expect(missing.blocks[0]?.error).toMatch(/no table matches table after/);
    const bad = locateHtml(
      {
        ...tou,
        blocks: [
          { ...(tou.blocks[0] as RateTemplate["blocks"][number]), locator: { selector: "[[" } },
        ],
      },
      "<table></table>",
    );
    expect(bad.blocks[0]?.error).toMatch(/isn't a valid CSS selector/);
  });

  it("refuses a page of the wrong kind", async () => {
    expect(await locate(tou, "application/pdf", Buffer.from("%PDF-1.4"))).toMatchObject({
      error: /is a PDF/,
    });
    expect(
      await locate({ ...tou, sourceType: "pdf-text" }, "text/html", Buffer.from("<p>x</p>")),
    ).toMatchObject({
      error: /reads a PDF/,
    });
    expect(
      await locate(
        { ...tou, sourceType: "pdf-text" },
        "application/pdf",
        Buffer.from("%PDF-broken"),
      ),
    ).toMatchObject({
      error: /couldn't be read/,
    });
  });

  it("reads PDF text into a section", async () => {
    const t: RateTemplate = {
      schema: 1,
      target: "rpp",
      sourceType: "pdf-text",
      effectiveTo: { rule: "open" },
      blocks: [
        {
          locator: { start: "Tiered prices", end: "End of prices" },
          effectiveFrom: { pattern: "effective (\\d{4}-\\d{2}-\\d{2})", format: "yyyy-MM-dd" },
          records: [
            {
              key: "tiered",
              fields: {
                tier1: {
                  value: { pattern: "Tier 1 ([\\d.]+)", unit: "cents_per_kwh" },
                  range: [1, 40],
                },
                tier2: {
                  value: { pattern: "Tier 2 ([\\d.]+)", unit: "cents_per_kwh" },
                  range: [1, 40],
                },
              },
            },
          ],
        },
      ],
    };
    // Synthetic PDF (made-up numbers).
    const doc = await locate(
      t,
      "application/pdf",
      syntheticPdf([
        "Rate order",
        "Tiered prices effective 2031-05-01",
        "Tier 1 10.5",
        "Tier 2 12.5",
        "End of prices",
        "Tier 1 99",
      ]),
    );
    if ("error" in doc) throw new Error(doc.error);
    expect(doc.blocks[0]?.text).toMatch(
      /^Tiered prices effective 2031-05-01 Tier 1 10\.5 Tier 2 12\.5\s*$/,
    );
    const none = await locate(
      {
        ...t,
        blocks: [
          { ...(t.blocks[0] as RateTemplate["blocks"][number]), locator: { start: "Nope" } },
        ],
      },
      "application/pdf",
      syntheticPdf(["x"]),
    );
    expect(none).toMatchObject({ blocks: [{ error: /no text matches/ }] });
  });
});

/** A minimal one-page PDF with one line of Helvetica text per entry. */
describe("RS-2 a template's patterns can't stall the server", () => {
  const page = Buffer.from(
    `<p>${"a".repeat(40)}!</p><table><tr><th>Tier</th><th>Price</th></tr><tr><td>Tier 1</td><td>9</td></tr></table>`,
  );
  const template = (after: string) =>
    ({
      schema: 1,
      target: "rpp",
      sourceType: "html-table",
      effectiveTo: { rule: "open" },
      blocks: [{ locator: { after }, records: [] }],
    }) as unknown as RateTemplate;

  it("a pattern that backtracks for ever is stopped and reported; a normal one runs", async () => {
    const t0 = Date.now();
    const slow = await parseInWorker(template("^(a+)+$"), "text/html", page, 1000);
    expect(slow).toEqual({ error: expect.stringMatching(/took over 1 s and was stopped/) });
    expect(Date.now() - t0).toBeLessThan(5000);
    const fine = await parseInWorker(template("a!$"), "text/html", page, 5000);
    expect(fine).toMatchObject({ result: { ok: false, checks: [] } });
  });
});

function syntheticPdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const content = `BT /F1 12 Tf 72 720 Td ${lines.map((l, i) => `${i ? "0 -16 Td " : ""}(${esc(l)}) Tj`).join(" ")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** The two seed pages from the snapshots, optionally edited. */
function seedPages(
  edit: { oeb?: (s: string) => string; hydro?: (s: string) => string } = {},
): FetchOptions {
  const files = fixtureFetch(RATE_FIXTURES);
  return {
    resolve: files.resolve,
    transport: async (url, to, limits) => {
      const res = await files.transport(url, to, limits);
      const e = url.hostname.includes("oeb") ? edit.oeb : edit.hydro;
      return e ? { ...res, body: Buffer.from(e(res.body.toString("utf8"))) } : res;
    },
  };
}

describe("RS-1..4 over the API", () => {
  async function app(fetchOpts?: FetchOptions) {
    const { app, db } = await makeApp({}, undefined, fetchOpts);
    const s = await setupAdmin(app);
    const call = async (
      method: "GET" | "POST" | "PUT" | "DELETE",
      url: string,
      payload?: object,
    ) => {
      const r = await app.inject({ method, url, payload, headers: s.headers });
      return { status: r.statusCode, body: r.json() };
    };
    return { app, db, call };
  }
  const actions = (db: Awaited<ReturnType<typeof app>>["db"]) =>
    (
      db.$client.prepare("SELECT action FROM audit_log ORDER BY id").all() as { action: string }[]
    ).map((r) => r.action);

  it("seeds two sources; a check of the unchanged pages finds nothing to apply", async () => {
    const { db, call } = await app();
    const list = await call("GET", "/api/rates/sources");
    expect(
      list.body.sources.map((x: { name: string; version: number }) => [x.name, x.version]),
    ).toEqual(RATE_SOURCE_SEEDS.map((x) => [x.name, 1]));
    const check = await call("POST", "/api/rates/check");
    expect(check.status).toBe(200);
    for (const src of check.body.sources) {
      expect(src.ok, src.error).toBe(true);
      expect(src.hasChanges).toBe(false);
      expect(src.changes.every((c: { kind: string }) => c.kind === "unchanged")).toBe(true);
    }
    const apply = await call("POST", "/api/rates/apply", {
      checkId: check.body.checkId,
      sourceIds: check.body.sources.map((x: { sourceId: number }) => x.sourceId),
    });
    expect(apply.status).toBe(422);
    expect(apply.body.error).toMatch(/already match/);
    expect(actions(db)).toEqual(expect.arrayContaining(["rates.check", "rates.reject"]));
  });

  it("shows a changed price, applies it on approval, and audits both", async () => {
    const { db, call } = await app(
      seedPages({ oeb: (s) => s.replace("<td>18.9</td>", "<td>19.9</td>") }),
    );
    const check = await call("POST", "/api/rates/check");
    const oeb = check.body.sources.find((x: { url: string }) => x.url.includes("oeb.ca"));
    expect(oeb.ok).toBe(true);
    expect(oeb.hasChanges).toBe(true);
    const changed = oeb.changes.find((c: { kind: string }) => c.kind === "changed");
    expect(changed).toMatchObject({ key: "tou", effectiveFrom: "2026-11-01", sourceUrl: oeb.url });
    expect(changed.fields.find((f: { name: string }) => f.name === "on")).toEqual({
      name: "on",
      before: 18.9,
      after: 19.9,
    });
    // Nothing is written by the check.
    const before = db.$client
      .prepare(
        "SELECT prices_json FROM tariff_prices WHERE plan='tou' AND effective_from='2026-11-01'",
      )
      .get() as { prices_json: string };
    expect(JSON.parse(before.prices_json).on).toBe(18.9);

    const apply = await call("POST", "/api/rates/apply", {
      checkId: check.body.checkId,
      sourceIds: [oeb.sourceId],
    });
    expect(apply.status).toBe(200);
    const row = db.$client
      .prepare(
        "SELECT prices_json, source, verified FROM tariff_prices WHERE plan='tou' AND effective_from='2026-11-01'",
      )
      .get() as { prices_json: string; source: string; verified: number };
    expect(JSON.parse(row.prices_json).on).toBe(19.9);
    expect(row.source).toMatch(/^OEB electricity prices \(RPP\), checked \d{4}-\d{2}-\d{2}$/);
    expect(row.verified).toBe(1);
    expect(actions(db).slice(-2)).toEqual(["rates.check", "rates.apply"]);
    expect(verifyAudit(db).ok).toBe(true);
    // A check is used once.
    expect(
      (
        await call("POST", "/api/rates/apply", {
          checkId: check.body.checkId,
          sourceIds: [oeb.sourceId],
        })
      ).status,
    ).toBe(409);
  });

  it("a page that no longer parses is reported plainly and changes nothing", async () => {
    const { db, call } = await app(
      seedPages({ hydro: (s) => s.replace(/Line loss adjustment factor/g, "Loss") }),
    );
    const delivery = () =>
      db.$client.prepare("SELECT value_json FROM settings WHERE key='delivery.rates'").get();
    const check = await call("POST", "/api/rates/check");
    const hydro = check.body.sources.find((x: { url: string }) => x.url.includes("hydroone"));
    expect(hydro.ok).toBe(false);
    expect(hydro.error).toMatch(/lossFactor: no row matches \/\^Line loss adjustment factor\//);
    expect(hydro.rows).toEqual([]);
    expect(hydro.changes).toEqual([]);
    const apply = await call("POST", "/api/rates/apply", {
      checkId: check.body.checkId,
      sourceIds: [hydro.sourceId],
    });
    expect(apply.status).toBe(422);
    expect(apply.body.error).toMatch(/didn't parse completely/);
    expect(delivery()).toBeUndefined();
  });

  it("refuses to apply a check after the tables changed", async () => {
    const { call } = await app(
      seedPages({ oeb: (s) => s.replace("<td>18.9</td>", "<td>19.9</td>") }),
    );
    const check = await call("POST", "/api/rates/check");
    await call("PUT", "/api/settings/delivery.rateClass", { value: "UR" }); // not a table: still fine
    const tariffs = (await call("GET", "/api/tariffs")).body;
    const row = (tariffs.rows ?? tariffs).find((r: { plan: string }) => r.plan === "tiered");
    const edit = await call("PATCH" as never, `/api/tariffs/${row.id}`, {
      effectiveFrom: row.effectiveFrom,
      effectiveTo: row.effectiveTo,
      prices: row.prices,
      verified: row.verified,
      source: "hand edit",
    });
    expect(edit.status).toBe(200);
    const oeb = check.body.sources.find((x: { url: string }) => x.url.includes("oeb.ca"));
    const apply = await call("POST", "/api/rates/apply", {
      checkId: check.body.checkId,
      sourceIds: [oeb.sourceId],
    });
    expect(apply.status).toBe(409);
    expect(apply.body.error).toMatch(/changed since this check/);
  });

  it("Test is a dry run; Save makes a new version; bad templates and URLs are refused", async () => {
    const { db, call } = await app();
    const versions = () =>
      (
        db.$client.prepare("SELECT count(*) AS n FROM rate_template_versions").get() as {
          n: number;
        }
      ).n;
    const src = (await call("GET", "/api/rates/sources")).body.sources[0];
    const n = versions();
    const test = await call("POST", `/api/rates/sources/${src.id}/test`, {
      template: src.template,
    });
    expect(test.status).toBe(200);
    expect(test.body.ok).toBe(true);
    expect(test.body.parse.checks.length).toBe(9);
    expect(test.body.changes.every((c: { kind: string }) => c.kind === "unchanged")).toBe(true);
    expect(versions()).toBe(n);
    expect(actions(db).at(-1)).toBe("rates.test");

    const bad = await call("POST", `/api/rates/sources/${src.id}/template`, {
      template: { ...src.template, effectiveFrom: undefined },
    });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toMatch(/no effective date rule/);

    const saved = await call("POST", `/api/rates/sources/${src.id}/template`, {
      template: src.template,
      note: "same again",
    });
    expect(saved.body.version).toBe(2);
    expect(saved.body.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);

    expect(
      (
        await call("PUT", `/api/rates/sources/${src.id}`, {
          name: "x",
          url: "http://www.oeb.ca/",
          enabled: true,
        })
      ).status,
    ).toBe(400);
    const off = await call("PUT", `/api/rates/sources/${src.id}`, {
      name: src.name,
      url: src.url,
      enabled: false,
    });
    expect(off.body.enabled).toBe(false);
    const check = await call("POST", "/api/rates/check");
    expect(check.body.sources).toHaveLength(1);

    const added = await call("POST", "/api/rates/sources", {
      name: "Copy",
      url: "https://www.oeb.ca/consumer-information-and-protection/electricity-rates",
      enabled: false,
      template: src.template,
    });
    expect(added.status).toBe(201);
    expect((await call("DELETE", `/api/rates/sources/${added.body.id}`)).status).toBe(200);
    expect(actions(db)).toEqual(
      expect.arrayContaining([
        "rates.template.save",
        "rates.source.update",
        "rates.source.create",
        "rates.source.delete",
      ]),
    );
  });

  it("a test against a blocked address reports it and saves nothing", async () => {
    const { call } = await app(fake({ "www.oeb.ca": ["127.0.0.1"] }, {}));
    const src = (await call("GET", "/api/rates/sources")).body.sources[0];
    const test = await call("POST", `/api/rates/sources/${src.id}/test`, {
      template: src.template,
    });
    expect(test.body.ok).toBe(false);
    expect(test.body.error).toMatch(
      /Couldn't fetch the page: www\.oeb\.ca: 127\.0\.0\.1 is a private/,
    );
  });
});
