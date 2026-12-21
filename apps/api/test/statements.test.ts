/**
 * Tenant statements (SPEC §4.16): reconciliation to the Coach page, the bills table, true-up,
 * void / re-issue, immutability, numbering and the PDF's text. Synthetic data and names only.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { billRows, fmtCents, glanceLines, type StatementDoc } from "@coachpotato/core";
import { extractText } from "unpdf";
import { beforeAll, describe, expect, it } from "vitest";
import { renderStatementPdf, statementPdfDefinition } from "../src/statements/pdf.ts";
import { fixture, makeApp, type Session, setupAdmin, upload } from "./helpers.ts";

type App = Awaited<ReturnType<typeof makeApp>>["app"];
interface Ctx {
  app: App;
  s: Session;
}
interface Preview {
  id: number;
  status: string;
  number: string | null;
  doc: StatementDoc;
  live: boolean;
  coachTotalCad?: number;
  reissueOfId: number | null;
  pdfSha256: string | null;
}

const NAMES = [
  ["statements.issuerName", "Sample Landlord"],
  ["statements.tenantName", "Sample Tenant"],
  ["statements.issuerAddress", "1 Sample St\nSampletown ON A1A 1A1"],
  ["statements.tenantAddress", "1 Sample St (rear)\r\nSampletown ON A1A 1A1"],
  ["statements.payment", "E-transfer to landlord@example.test"],
] as const;

async function setup(files: string[]): Promise<Ctx> {
  const { app } = await makeApp();
  const s = await setupAdmin(app);
  await upload(
    app,
    s,
    files.map((f) => ({
      name: f === "green-button.synthetic.xml" ? "gb.xml" : f,
      bytes: fixture(f),
    })),
  );
  const sensors = (await app.inject({ url: "/api/sensors", headers: s.headers })).json()
    .sensors as { id: number; kind: string }[];
  await app.inject({
    method: "POST",
    url: `/api/sensors/${sensors.find((x) => x.kind === "ct")?.id}/clock`,
    headers: s.headers,
    payload: { clockMode: "fixed_offset", clockOffsetMinutes: -240 },
  });
  for (const [key, value] of NAMES) await setting({ app, s }, key, value);
  return { app, s };
}

async function setting(c: Ctx, key: string, value: unknown) {
  const r = await c.app.inject({
    method: "PUT",
    url: `/api/settings/${key}`,
    headers: c.s.headers,
    payload: { value },
  });
  expect(r.statusCode, r.body).toBe(200);
}

const api = (c: Ctx) => ({
  async draft(body: Record<string, unknown>) {
    const r = await c.app.inject({
      method: "POST",
      url: "/api/statements",
      headers: c.s.headers,
      payload: body,
    });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as number;
  },
  async preview(id: number) {
    const r = await c.app.inject({ url: `/api/statements/${id}`, headers: c.s.headers });
    expect(r.statusCode, r.body).toBe(200);
    return r.json() as Preview;
  },
  async issue(id: number) {
    const r = await c.app.inject({
      method: "POST",
      url: `/api/statements/${id}/issue`,
      headers: c.s.headers,
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json() as Preview;
  },
  async void(id: number, reason = "Issued for the wrong period") {
    const r = await c.app.inject({
      method: "POST",
      url: `/api/statements/${id}/void`,
      headers: c.s.headers,
      payload: { reason },
    });
    expect(r.statusCode, r.body).toBe(200);
  },
  async download(id: number) {
    const r = await c.app.inject({ url: `/api/statements/${id}/download`, headers: c.s.headers });
    expect(r.statusCode).toBe(200);
    return r;
  },
  async coach(query: string) {
    const r = await c.app.inject({ url: `/api/coach?${query}`, headers: c.s.headers });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().statement as {
      total: { totalCad: number; usageAllInCad: number; kwh: number };
      rows: { key: string; kwh: number }[];
    };
  },
});

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
/** Each page's text, whitespace collapsed (a long label may wrap inside its cell). */
const pages = async (b: Uint8Array) =>
  ((await extractText(new Uint8Array(b), { mergePages: false })).text as string[]).map((t) =>
    t.replace(/\s+/g, " "),
  );
/** Characters in the document the embedded Roboto can't draw (they'd print as boxes). */
function missingGlyphs(doc: StatementDoc): string[] {
  const req = createRequire(import.meta.url);
  const pdfmake = req.resolve("pdfmake");
  const fontkit = req(req.resolve("fontkit", { paths: [pdfmake] })) as {
    openSync: (p: string) => { hasGlyphForCodePoint: (c: number) => boolean };
  };
  const fonts = ["Regular", "Medium", "Italic"].map((w) =>
    fontkit.openSync(req.resolve(`pdfmake/fonts/Roboto/Roboto-${w}.ttf`)),
  );
  const text: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") text.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(doc);
  const chars = new Set([
    ...text.join(""),
    ...glanceLines(doc).join(""),
    ...billRows(doc).flat().join(""),
  ]);
  return [...chars].filter(
    (ch) => ch.trim() && !fonts.every((f) => f.hasGlyphForCodePoint(ch.codePointAt(0) as number)),
  );
}

const torontoYear = () => Temporal.Now.plainDateISO("America/Toronto").year;

describe("statements: reconciliation, bills table, lifecycle (meter + bills Jan–Apr 2026)", () => {
  let c: Ctx;
  let a: ReturnType<typeof api>;
  let jan: Preview;
  let febBill: Preview;
  beforeAll(async () => {
    c = await setup(["HH.CSV", "green-button.synthetic.xml"]);
    a = api(c);
  }, 60_000);

  it("issues a month whose PDF total and lines reconcile to /api/coach to the cent", async () => {
    const coach = await a.coach("from=2026-01-01&to=2026-01-31&by=month");
    const id = await a.draft({ kind: "month", from: "2026-01-01", to: "2026-01-31" });
    const live = await a.preview(id);
    expect(live.live).toBe(true);
    expect(live.doc.figures.totalCad).toBeCloseTo(coach.total.totalCad, 10);
    expect(live.doc.chargesCents).toBe(Math.round(coach.total.totalCad * 100));
    expect(live.doc.lines.reduce((s, l) => s + l.cents, 0)).toBe(live.doc.chargesCents);

    jan = await a.issue(id);
    expect(jan.number).toBe(`CP-${torontoYear()}-001`);
    expect(jan.doc.totalCents).toBe(Math.round(coach.total.totalCad * 100));
    const dl = await a.download(id);
    expect(dl.headers["content-disposition"]).toBe(
      `attachment; filename="coach-house-statement-${jan.number}.pdf"`,
    );
    expect(sha(dl.rawPayload)).toBe(jan.pdfSha256);

    const text = await pages(dl.rawPayload);
    expect(text.length).toBeGreaterThanOrEqual(2);
    text.forEach((t, i) => {
      expect(t).toContain("This is not a bill from Hydro One.");
      expect(t).toContain("Prepared by Sample Landlord");
      expect(t).toContain(`${jan.number} · Page ${i + 1}/${text.length}`);
    });
    const all = text.join("\n");
    for (const l of jan.doc.lines) expect(all).toContain(fmtCents(l.cents));
    expect(all).toContain(fmtCents(jan.doc.totalCents));
    expect(all).toContain("Sample Tenant");
    // (1) The HST line says what it is and is part of the total like every other line.
    const hst = jan.doc.lines.find((l) => l.key === "hst");
    expect(hst?.label).toBe("HST paid to Hydro One on this usage (recovered at cost)");
    expect(hst?.detail).toMatch(/^13 % of \$[\d,]+\.\d\d before the rebate$/);
    expect(hst?.cents).toBeGreaterThan(0);
    expect(all).toContain("HST paid to Hydro One on this usage (recovered at cost)");
    expect(all).not.toContain("Includes HST");
    expect(all).toContain("How this is calculated");
  });

  it("reconciles a bill period to the Coach page grouped by bill", async () => {
    const list = (await c.app.inject({ url: "/api/statements", headers: c.s.headers })).json();
    expect(list.options.bills.map((b: { from: string }) => b.from)).toEqual([
      "2026-04-01",
      "2026-03-02",
      "2026-02-01",
      "2026-01-01",
    ]);
    const coach = await a.coach("from=2026-02-01&to=2026-03-01&by=bill");
    const id = await a.draft({ kind: "bill", from: "2026-02-01", to: "2026-03-01" });
    febBill = await a.issue(id);
    expect(febBill.doc.totalCents).toBe(Math.round(coach.total.totalCad * 100));
    expect(febBill.doc.period.label).toBe("Bill period Feb 1 – Mar 1, 2026");
    const all = (await pages((await a.download(id)).rawPayload)).join("\n");
    expect(all).toContain(fmtCents(febBill.doc.totalCents));
  });

  it("reconciles a custom range", async () => {
    const coach = await a.coach("from=2026-06-10&to=2026-06-24&by=month");
    const p = await a.preview(
      await a.draft({ kind: "custom", from: "2026-06-10", to: "2026-06-24" }),
    );
    expect(p.doc.chargesCents).toBe(Math.round(coach.total.totalCad * 100));
    expect(p.doc.daily).toHaveLength(15);
  });

  it("charges no fixed share by default, and the chosen share when a draft overrides it", async () => {
    await setting(c, "coach.fixedCharge", { mode: "kwh_share" });
    const withShare = await a.coach("from=2026-07-01&to=2026-07-31&by=month");
    const over = await a.preview(
      await a.draft({
        kind: "month",
        from: "2026-07-01",
        to: "2026-07-31",
        fixedCharge: { mode: "kwh_share" },
      }),
    );
    expect(over.doc.chargesCents).toBe(Math.round(withShare.total.totalCad * 100));
    expect(over.doc.lines.some((l) => l.key === "fixed" && l.cents > 0)).toBe(true);

    // The coach setting says kwh_share, but a statement without an override charges none.
    const plain = await a.preview(
      await a.draft({ kind: "month", from: "2026-07-01", to: "2026-07-31" }),
    );
    await setting(c, "coach.fixedCharge", { mode: "not_included" });
    const without = await a.coach("from=2026-07-01&to=2026-07-31&by=month");
    expect(plain.doc.chargesCents).toBe(Math.round(without.total.totalCad * 100));
    expect(plain.doc.lines.some((l) => l.key === "fixed")).toBe(false);
    expect(over.doc.chargesCents).toBeGreaterThan(plain.doc.chargesCents);
  });

  it("refuses a bill period that isn't an imported bill, and a reversed range", async () => {
    for (const payload of [
      { kind: "bill", from: "2026-06-01", to: "2026-06-30" },
      { kind: "custom", from: "2026-06-30", to: "2026-06-01" },
    ]) {
      const r = await c.app.inject({
        method: "POST",
        url: "/api/statements",
        headers: c.s.headers,
        payload,
      });
      expect(r.statusCode).toBe(400);
    }
  });

  it("lists the bills a month touches with their totals, and the unbilled rest", async () => {
    const coach = await a.coach("from=2026-03-01&to=2026-03-31&by=month");
    const mar = await a.preview(
      await a.draft({ kind: "month", from: "2026-03-01", to: "2026-03-31" }),
    );
    expect(mar.doc.bills.map((b) => b.period)).toEqual([
      "Feb 1 – Mar 1, 2026",
      "Mar 2 – Mar 31, 2026",
    ]);
    // (2) A partial bill shows the dates this statement covers, not a misleading share.
    expect(mar.doc.bills.map((b) => b.covered)).toEqual(["Mar 1, 1 of 29 days", "All 30 days"]);
    for (const b of mar.doc.bills) expect(b.accountTotalCents).toBeGreaterThan(0);
    const marPdfId = await a.draft({ kind: "custom", from: "2026-03-01", to: "2026-03-31" });
    const marHtml = (
      await c.app.inject({ url: `/api/statements/${marPdfId}`, headers: c.s.headers })
    ).json().html as string;
    expect(marHtml).toContain("Charged on this statement");
    expect(marHtml).toContain("Mar 1, 1 of 29 days");
    expect(marHtml).not.toContain(">Share<");
    const charged =
      mar.doc.bills.reduce((s, b) => s + b.chargedCents, 0) + (mar.doc.unbilledCents ?? 0);
    expect(Math.abs(charged - Math.round(coach.total.usageAllInCad * 100))).toBeLessThanOrEqual(2);

    const may = await a.preview(
      await a.draft({ kind: "month", from: "2026-05-01", to: "2026-05-31" }),
    );
    const mayCoach = await a.coach("from=2026-05-01&to=2026-05-31&by=month");
    expect(may.doc.bills).toEqual([]);
    expect(may.doc.unbilledCents).toBe(Math.round(mayCoach.total.usageAllInCad * 100));
    expect(may.doc.footnotes.join(" ")).toContain("aren't on a Hydro One bill yet");
  });

  it("draws daily bars that add up to the period's kWh, and compares like the Coach page", async () => {
    const mar = await a.preview(
      await a.draft({ kind: "month", from: "2026-03-01", to: "2026-03-31" }),
    );
    const daily = mar.doc.daily.reduce((s, d) => s + (d.kwh ?? 0), 0);
    expect(daily).toBeCloseTo(mar.doc.glance.kwh, 6);
    expect(mar.doc.daily).toHaveLength(31);

    const feb = await a.coach("from=2026-02-01&to=2026-02-28&by=month");
    expect(mar.doc.glance.previous).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
    expect(mar.doc.glance.previous.kwh).toBeCloseTo(feb.total.kwh, 6);
    expect(mar.doc.glance.lastYear.kwh).toBeNull();
    expect(mar.doc.monthly).toHaveLength(13);
    expect(mar.doc.monthly.at(-1)?.month).toBe("2026-03");
    expect(mar.doc.monthly[0]?.kwh).toBeNull();
  });

  it("refuses an overlapping issue, voids with a reason, and re-issues under a new number", async () => {
    const dup = await a.draft({ kind: "month", from: "2026-01-01", to: "2026-01-31" });
    const overlap = await c.app.inject({
      method: "POST",
      url: `/api/statements/${dup}/issue`,
      headers: c.s.headers,
    });
    expect(overlap.statusCode).toBe(409);

    const short = await c.app.inject({
      method: "POST",
      url: `/api/statements/${jan.id}/void`,
      headers: c.s.headers,
      payload: { reason: "x" },
    });
    expect(short.statusCode).toBe(400);
    await a.void(jan.id);
    const voided = await a.preview(jan.id);
    expect(voided.status).toBe("void");
    expect(voided.doc.totalCents).toBe(jan.doc.totalCents);
    expect(sha((await a.download(jan.id)).rawPayload)).toBe(jan.pdfSha256);

    const re = await c.app.inject({
      method: "POST",
      url: `/api/statements/${jan.id}/reissue`,
      headers: c.s.headers,
    });
    expect(re.statusCode).toBe(201);
    expect(re.json().reissueOfId).toBe(jan.id);
    const again = await a.issue(re.json().id);
    expect(again.number).not.toBe(jan.number);
    expect(again.number).not.toBe(febBill.number);
    expect(again.doc.totalCents).toBe(jan.doc.totalCents);
  });

  it("keeps an issued snapshot and PDF unchanged after a rate change, a re-import and a rebuild", async () => {
    const row = () =>
      c.app.db.$client
        .prepare(
          "SELECT snapshot_json, pdf_sha256, hex(pdf_blob) AS pdf FROM statements WHERE id = ?",
        )
        .get(febBill.id) as { snapshot_json: string; pdf_sha256: string; pdf: string };
    const before = row();
    const hst = (await c.app.inject({ url: "/api/settings", headers: c.s.headers })).json()
      .settings["tariff.hst"].value as { percent: number }[];

    await setting(
      c,
      "tariff.hst",
      hst.map((r) => ({ ...r, percent: 5 })),
    );
    await upload(c.app, c.s, [
      { name: "gb-again.xml", bytes: fixture("green-button.synthetic.xml") },
    ]);
    const rebuilt = await c.app.inject({
      method: "POST",
      url: "/api/maintenance/rebuild",
      headers: c.s.headers,
      payload: { confirm: true },
    });
    expect(rebuilt.statusCode, rebuilt.body).toBe(200);
    expect(row()).toEqual(before);
    expect((await a.preview(febBill.id)).doc).toEqual(JSON.parse(before.snapshot_json));
    expect(sha((await a.download(febBill.id)).rawPayload)).toBe(before.pdf_sha256);
    await setting(c, "tariff.hst", hst);

    const db = c.app.db.$client;
    for (const sql of [
      "UPDATE statements SET status = 'draft' WHERE id = ?",
      "UPDATE statements SET snapshot_json = '{}' WHERE id = ?",
      "UPDATE statements SET pdf_sha256 = 'x' WHERE id = ?",
      "DELETE FROM statements WHERE id = ?",
    ])
      expect(() => db.prepare(sql).run(febBill.id), sql).toThrow();
    expect(() =>
      db.prepare("UPDATE statements SET void_reason = 'changed' WHERE id = ?").run(jan.id),
    ).toThrow(/immutable/);
    expect(() =>
      db.prepare("UPDATE statements SET status = 'issued' WHERE id = ?").run(jan.id),
    ).toThrow(/only moves/);
  });

  it("re-renders a snapshot to the same PDF bytes (the issue time is the creation date)", async () => {
    const doc = (await a.preview(febBill.id)).doc;
    expect(doc.issuedAt).not.toBeNull();
    const again = await renderStatementPdf(doc, new Date(doc.issuedAt as string));
    expect(again.sha256).toBe(febBill.pdfSha256);
  });

  it("numbers per prefix and year, after every number used", async () => {
    const year = torontoYear();
    const snap = JSON.stringify({
      adjustments: [],
      totalCents: 100,
      figures: { lines: {}, totalCents: 100, billedShare: 1 },
    });
    const ins = c.app.db.$client.prepare(
      `INSERT INTO statements (status, kind, period_from, period_to, number, snapshot_json, pdf_blob,
        pdf_sha256, created_at, created_by, updated_at, updated_by)
       VALUES ('issued', 'month', ?, ?, ?, ?, x'00', 'x', 'x', 'x', 'x', 'x')`,
    );
    ins.run("2020-01-01", "2020-01-31", `CP-${year}-007`, snap);
    ins.run("2020-02-01", "2020-02-29", `CP-${year - 1}-050`, snap);
    const aug = await a.issue(
      await a.draft({ kind: "month", from: "2026-08-01", to: "2026-08-31" }),
    );
    expect(aug.number).toBe(`CP-${year}-008`);
    await setting(c, "statements.prefix", "XY");
    const sep = await a.issue(
      await a.draft({ kind: "month", from: "2026-09-01", to: "2026-09-30" }),
    );
    expect(sep.number).toBe(`XY-${year}-001`);
    await setting(c, "statements.prefix", "CP");
  });

  it("gives two statements issued at once different numbers", async () => {
    const ids = [
      await a.draft({ kind: "month", from: "2026-10-01", to: "2026-10-31" }),
      await a.draft({ kind: "month", from: "2026-11-01", to: "2026-11-30" }),
    ];
    const out = await Promise.all(
      ids.map((id) =>
        c.app.inject({ method: "POST", url: `/api/statements/${id}/issue`, headers: c.s.headers }),
      ),
    );
    for (const r of out) expect(r.statusCode, r.body).toBe(200);
    const numbers = out.map((r) => r.json().number as string);
    expect(new Set(numbers).size).toBe(2);
  });

  it("needs the issuer and tenant names to issue", async () => {
    await setting(c, "statements.tenantName", "");
    const id = await a.draft({ kind: "month", from: "2026-12-01", to: "2026-12-10" });
    const r = await c.app.inject({
      method: "POST",
      url: `/api/statements/${id}/issue`,
      headers: c.s.headers,
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toContain("tenant name");
    await setting(c, "statements.tenantName", "Sample Tenant");
  });

  it("audits personal settings without their values", async () => {
    await setting(c, "statements.tenantName", "Secret Name");
    const audit = await c.app.inject({ url: "/api/audit?limit=50", headers: c.s.headers });
    expect(audit.statusCode).toBe(200);
    const hit = (audit.json().entries as { entityId: string; after: unknown }[]).find(
      (e) => e.entityId === "statements.tenantName",
    );
    expect(JSON.stringify(hit)).not.toContain("Secret Name");
    expect(hit?.after).toEqual({ set: true });
    await setting(c, "statements.tenantName", "Sample Tenant");
  });
});

describe("statements: true-up (TS-4)", () => {
  let c: Ctx;
  let a: ReturnType<typeof api>;
  beforeAll(async () => {
    // The clamp alone first: April is priced from the published rates (estimated).
    c = await setup(["HH.CSV"]);
    a = api(c);
  }, 60_000);

  it("adjusts an estimated statement once its bill arrives, once, and again after a void", async () => {
    const apr = await a.issue(
      await a.draft({ kind: "month", from: "2026-04-01", to: "2026-04-30" }),
    );
    expect(apr.doc.figures.billedShare).toBe(0);
    expect(apr.doc.lines.find((l) => l.key === "off")?.marks).toContain("*");

    await upload(c.app, c.s, [{ name: "gb.xml", bytes: fixture("green-button.synthetic.xml") }]);
    const aprNow = await a.coach("from=2026-04-01&to=2026-04-30&by=month");
    const mayId = await a.draft({ kind: "month", from: "2026-05-01", to: "2026-05-31" });
    const may = await a.preview(mayId);
    expect(may.doc.adjustments).toHaveLength(1);
    const adj = may.doc.adjustments[0] as StatementDoc["adjustments"][number];
    expect(adj.number).toBe(apr.number);
    expect(adj.reason).toBe("estimated_to_billed");
    expect(adj.title).toBe(`Adjustment for statement ${apr.number} (estimated, now billed)`);
    expect(adj.cents).toBe(Math.round(aprNow.total.totalCad * 100) - apr.doc.totalCents);
    expect(adj.cents).not.toBe(0);
    expect(adj.lines.reduce((s, l) => s + l.cents, 0)).toBe(adj.cents);
    expect(may.doc.totalCents).toBe(may.doc.chargesCents + adj.cents);

    const issuedMay = await a.issue(mayId);
    expect(missingGlyphs(issuedMay.doc)).toEqual([]);
    const all = (await pages((await a.download(mayId)).rawPayload)).join("\n");
    expect(all).toContain(`Adjustment for statement ${apr.number}`);
    expect(all).toContain(fmtCents(issuedMay.doc.totalCents));

    // Settled: June carries nothing for April.
    const junId = await a.draft({ kind: "month", from: "2026-06-01", to: "2026-06-30" });
    expect((await a.preview(junId)).doc.adjustments).toEqual([]);

    // A rate change moves May's (estimated) figures: June adjusts May, not April again.
    const oer = (await c.app.inject({ url: "/api/settings", headers: c.s.headers })).json()
      .settings["tariff.oer"].value as { percent: number }[];
    await setting(
      c,
      "tariff.oer",
      oer.map((r) => ({ ...r, percent: 0 })),
    );
    const june = (await a.preview(junId)).doc;
    const mayAdj = june.adjustments.find((x) => x.number === issuedMay.number);
    expect(mayAdj?.reason).toBe("changed");
    expect(mayAdj?.title).toContain("rates or data changed");
    expect(mayAdj?.lines.find((l) => l.key === "oer")?.cents).toBeGreaterThan(0);
    // OER applies to billed hours too, so April moves again: "changed" this time, since its
    // bill was already settled.
    expect(june.adjustments.find((x) => x.number === apr.number)?.reason).toBe("changed");
    await setting(c, "tariff.oer", oer);
    expect((await a.preview(junId)).doc.adjustments).toEqual([]);

    // Voiding May drops the adjustment it carried, so June carries April's again.
    await a.void(mayId);
    const again = (await a.preview(junId)).doc.adjustments;
    expect(again.map((x) => x.number)).toEqual([apr.number]);
    expect(again[0]?.cents).toBe(adj.cents);
    expect(again[0]?.reason).toBe("estimated_to_billed");
  });
});

describe("statements: layout details", () => {
  let c: Ctx;
  let a: ReturnType<typeof api>;
  let doc: StatementDoc;
  let pdfText: string;
  let html: string;
  beforeAll(async () => {
    c = await setup(["HH.CSV", "green-button.synthetic.xml"]);
    a = api(c);
    const id = await a.draft({ kind: "month", from: "2026-03-01", to: "2026-03-31" });
    html = (await c.app.inject({ url: `/api/statements/${id}`, headers: c.s.headers })).json()
      .html as string;
    doc = (await a.issue(id)).doc;
    pdfText = (await pages((await a.download(id)).rawPayload)).join("\n");
  }, 60_000);

  it("prints the bills table with dates covered and the amount charged here (PDF)", () => {
    expect(pdfText).toContain("Dates covered");
    expect(pdfText).toContain("Charged on this statement");
    expect(pdfText).toContain("Mar 1, 1 of 29 days");
    expect(pdfText).toContain("All 30 days");
    for (const b of doc.bills) expect(pdfText).toContain(fmtCents(b.chargedCents));
  });

  it("keeps address line breaks in the PDF and the preview", () => {
    expect(html).toContain("1 Sample St<br>Sampletown ON A1A 1A1");
    expect(html).toContain("1 Sample St (rear)<br>Sampletown ON A1A 1A1");
    const def = JSON.stringify(statementPdfDefinition(doc, new Date(doc.issuedAt as string)));
    expect(def).toContain(JSON.stringify("1 Sample St"));
    expect(def).toContain(JSON.stringify("Sampletown ON A1A 1A1"));
    expect(def).toContain(JSON.stringify("1 Sample St (rear)\nSampletown ON A1A 1A1"));
    expect(pdfText).not.toContain("1 Sample St · Sampletown");
  });

  it("labels the 13 months with initials and the year once, and marks partial months", () => {
    expect(doc.monthly.map((m) => m.short)).toEqual([
      "M",
      "A",
      "M",
      "J",
      "J",
      "A",
      "S",
      "O",
      "N",
      "D '25",
      "J '26",
      "F",
      "M",
    ]);
    const by = Object.fromEntries(doc.monthly.map((m) => [m.month, m]));
    expect(by["2025-12"]?.partial).toBe(true); // the data starts on the 14th
    expect(by["2026-01"]?.partial).toBe(false);
    expect(by["2025-11"]?.partial).toBe(false); // no data: hatched, not partial
    expect(html).toContain("Partial month");
    expect(pdfText).toContain("Partial month");
    expect(pdfText).toContain("D '25");
  });

  it("serves the preview on a white, light-scheme page", () => {
    expect(html).toContain('<meta name="color-scheme" content="light"/>');
    expect(html).toMatch(/body\{[^}]*background:#fff/);
  });
});
