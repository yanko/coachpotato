/**
 * Tenant statements (SPEC §4.16): reconcile to coach, issue/void/re-issue, immutability, PDF text.
 */
import { createHash } from "node:crypto";
import { extractText } from "unpdf";
import { beforeAll, describe, expect, it } from "vitest";
import { fixture, makeApp, type Session, setupAdmin, upload } from "./helpers.ts";

type App = Awaited<ReturnType<typeof makeApp>>["app"];

let app: App;
let s: Session;
const monthFrom = "2026-01-01";
const monthTo = "2026-01-31";

beforeAll(async () => {
  ({ app } = await makeApp());
  s = await setupAdmin(app);
  await upload(app, s, [
    { name: "HH.CSV", bytes: fixture("HH.CSV") },
    { name: "gb.xml", bytes: fixture("green-button.synthetic.xml") },
  ]);
  const sensors = (await app.inject({ url: "/api/sensors", headers: s.headers })).json()
    .sensors as { id: number; kind: string }[];
  const clampId = sensors.find((x) => x.kind === "ct")?.id;
  await app.inject({
    method: "POST",
    url: `/api/sensors/${clampId}/clock`,
    headers: s.headers,
    payload: { clockMode: "fixed_offset", clockOffsetMinutes: -240 },
  });
  for (const [key, value] of [
    ["statements.issuerName", "Sample Landlord"],
    ["statements.tenantName", "Sample Tenant"],
    ["statements.issuerAddress", "1 Sample St"],
    ["statements.tenantAddress", "1 Sample St"],
    ["statements.payment", "E-transfer to sample@example.test"],
  ] as const) {
    await app.inject({
      method: "PUT",
      url: `/api/settings/${key}`,
      headers: s.headers,
      payload: { value },
    });
  }
}, 60_000);

const hdr = () => s.headers;
const coachTotal = async (from: string, to: string) => {
  const r = await app.inject({
    url: `/api/coach?from=${from}&to=${to}&by=month`,
    headers: hdr(),
  });
  expect(r.statusCode).toBe(200);
  return r.json().statement.total as { totalCad: number };
};

describe("statements lifecycle", () => {
  it("reconciles issued PDF totals to /api/coach to the cent", async () => {
    const coach = await coachTotal(monthFrom, monthTo);
    const draft = await app.inject({
      method: "POST",
      url: "/api/statements",
      headers: hdr(),
      payload: { kind: "month", from: monthFrom, to: monthTo },
    });
    expect(draft.statusCode, draft.body).toBe(201);
    const id = draft.json().id as number;

    const prev = await app.inject({ url: `/api/statements/${id}/preview`, headers: hdr() });
    expect(prev.statusCode, prev.body).toBe(200);
    const live = prev.json();
    expect(live.doc.figures.totalCad).toBeCloseTo(coach.totalCad, 10);
    expect(live.doc.chargesCents).toBe(Math.round(coach.totalCad * 100));

    const issued = await app.inject({
      method: "POST",
      url: `/api/statements/${id}/issue`,
      headers: hdr(),
    });
    expect(issued.statusCode, issued.body).toBe(200);
    const body = issued.json();
    expect(body.number).toMatch(/^CP-\d{4}-\d{3}$/);
    expect(body.totalCents).toBe(Math.round(coach.totalCad * 100));
    expect(body.pdfSha256).toMatch(/^[a-f0-9]{64}$/);

    const dl = await app.inject({ url: `/api/statements/${id}/download`, headers: hdr() });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["content-type"]).toContain("pdf");
    const bytes = Buffer.from(dl.rawPayload);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(body.pdfSha256);

    const { text } = await extractText(new Uint8Array(bytes), { mergePages: true });
    const joined = Array.isArray(text) ? text.join("\n") : String(text);
    expect(joined).toContain(body.number);
    expect(joined).toContain("Sample Landlord");
    expect(joined).toContain("Sample Tenant");
    expect(joined).toContain("not a bill from Hydro One");
    expect(joined).toMatch(/Amount due/i);
  });

  it("refuses overlapping issued periods and allows void → re-issue", async () => {
    const draft = await app.inject({
      method: "POST",
      url: "/api/statements",
      headers: hdr(),
      payload: { kind: "month", from: monthFrom, to: monthTo },
    });
    expect(draft.statusCode).toBe(201);
    const overlap = await app.inject({
      method: "POST",
      url: `/api/statements/${draft.json().id}/issue`,
      headers: hdr(),
    });
    expect(overlap.statusCode).toBe(409);

    const list = (await app.inject({ url: "/api/statements", headers: hdr() })).json()
      .statements as { id: number; status: string; number: string | null }[];
    const issued = list.find((r) => r.status === "issued");
    expect(issued).toBeTruthy();

    const voided = await app.inject({
      method: "POST",
      url: `/api/statements/${issued?.id}/void`,
      headers: hdr(),
      payload: { reason: "Wrong period for the tenant" },
    });
    expect(voided.statusCode, voided.body).toBe(200);
    expect(voided.json().status).toBe("void");

    // Immutability: cannot change the snapshot after void.
    const db = app.db;
    expect(() =>
      db.$client.prepare(`UPDATE statements SET snapshot_json = '{}' WHERE id = ?`).run(issued?.id),
    ).toThrow(/immutable/);

    const re = await app.inject({
      method: "POST",
      url: `/api/statements/${issued?.id}/reissue`,
      headers: hdr(),
    });
    expect(re.statusCode).toBe(201);
    const newId = re.json().id as number;
    const again = await app.inject({
      method: "POST",
      url: `/api/statements/${newId}/issue`,
      headers: hdr(),
    });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().number).not.toBe(issued?.number);
  });

  it("audits personal settings without values", async () => {
    await app.inject({
      method: "PUT",
      url: "/api/settings/statements.issuerName",
      headers: hdr(),
      payload: { value: "Secret Name Should Not Appear" },
    });
    const audit = await app.inject({ url: "/api/audit?limit=20", headers: hdr() });
    expect(audit.statusCode).toBe(200);
    const rows = audit.json().entries as {
      entityId: string;
      after: unknown;
      before: unknown;
    }[];
    const hit = rows.find((r) => r.entityId === "statements.issuerName");
    expect(hit).toBeTruthy();
    expect(JSON.stringify(hit)).not.toContain("Secret Name");
    expect(hit?.after).toEqual({ set: true });
  });
});
