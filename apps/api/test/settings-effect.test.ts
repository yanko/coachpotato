/**
 * No-op audit (v0.6.1): every setting changes some output: an API response, a file, or what a
 * scheduled job does. Each case measures the output, saves a non-default value through
 * `PUT /api/settings/:key` (as the UI does), measures again, and restores the default. A new
 * setting without a case here fails the first test, so a control that changes nothing can't ship.
 */
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SETTING_KEYS, type SettingKey } from "@coachpotato/schema";
import { beforeAll, describe, expect, it } from "vitest";
import { runNightly } from "../src/ops/index.ts";
import { fixture, makeApp, type Session, setupAdmin, upload } from "./helpers.ts";

type App = Awaited<ReturnType<typeof makeApp>>["app"];
type Json = Record<string, unknown>;

let app: App;
let s: Session;
/** A second instance with the clamp alone: its statement prices delivery from the table. */
let efergy: { app: App; s: Session };
let meterId: number;
let clampId: number;

const get = async (url: string) => {
  const r = await app.inject({ url, headers: s.headers });
  expect(r.statusCode, url).toBe(200);
  return r.json();
};
const current = async (key: SettingKey, on = { app, s }) =>
  (await on.app.inject({ url: "/api/settings", headers: on.s.headers })).json().settings[key].value;
const put = async (key: SettingKey, value: unknown, on = { app, s }) => {
  const r = await on.app.inject({
    method: "PUT",
    url: `/api/settings/${key}`,
    headers: on.s.headers,
    payload: { value },
  });
  expect(r.statusCode, `${key}: ${r.body}`).toBe(200);
};

/** The meter's plan comparison (all three plans, month by month). */
const meterCosts = async () => (await get(`/api/analytics/costs?sensor=${meterId}`)).comparison;
/** The coach-house statement (headline, rows, methods). */
const coach = async () => {
  const c = await get("/api/coach");
  return { statement: c.statement, rates: c.rates };
};

/** Future Toronto days for nightly runs, so each probe starts on a day with no nightly yet. */
let day = 0;
const nextDay = (time = "03:04") => {
  day += 1;
  const d = Temporal.PlainDate.from("2030-01-01").add({ days: day });
  return Temporal.ZonedDateTime.from(`${d}T${time}[America/Toronto]`);
};
/** Nightly backups after three older ones are added and tonight's runs (which prunes). */
let fakes = 0;
const nightlyKeptAfterRun = () => {
  const dir = join(app.ops.configDir, "backups");
  for (let i = 0; i < 3; i++) {
    fakes += 1;
    const filename = `coachpotato-older-${fakes}-nightly.zip`;
    writeFileSync(join(dir, filename), "x");
    const createdAt = `2020-01-01T00:00:${String(fakes).padStart(2, "0")}.000Z`;
    writeFileSync(
      join(dir, `${filename}.json`),
      JSON.stringify({ filename, createdAt, reason: "nightly", size: 1 }),
    );
  }
  runNightly(app.ops, nextDay());
  return readdirSync(dir).filter((f) => f.endsWith("-nightly.zip")).length;
};
/** The clamp-alone instance's coach-house statement. */
const efergyCoach = async () => {
  const c = (await efergy.app.inject({ url: "/api/coach", headers: efergy.s.headers })).json();
  return { statement: c.statement, rates: c.rates };
};

/** Log files: one 3 MB file per day for the last 20 days, then prune; returns what's left. */
const logFilesAfterPrune = () => {
  const dir = join(app.ops.configDir, "logs");
  for (const f of readdirSync(dir)) if (f.endsWith(".ndjson")) rmSync(join(dir, f));
  const today = Temporal.Now.plainDateISO("UTC");
  for (let i = 1; i <= 20; i++)
    writeFileSync(
      join(dir, `coachpotato-${today.subtract({ days: i })}-001.ndjson`),
      "y".repeat(3 * 1024 * 1024),
    );
  app.logs.prune();
  return readdirSync(dir).filter((f) => f.endsWith(".ndjson")).length;
};

interface Case {
  /** The non-default value to save, from the current one. */
  value: (cur: never) => unknown;
  /** What the setting should change. */
  probe: () => Promise<unknown> | unknown;
  /** What it changes, in words (the test's name). */
  effect: string;
  /** Measured on the clamp-alone instance. */
  efergy?: true;
}

const CASES: Record<SettingKey, Case> = {
  "instance.name": {
    value: () => "Lakeview",
    effect: "backup file names",
    probe: async () => {
      const r = await app.inject({ method: "POST", url: "/api/backups", headers: s.headers });
      return (r.json().filename as string).replace(/-\d{8}-\d{6}.*$/, "");
    },
  },
  "tariff.periods.tou": {
    value: (cur: { rules: { period: string }[] }) => ({
      ...cur,
      rules: cur.rules.map((r) => ({ ...r, period: r.period === "on" ? "mid" : r.period })),
    }),
    effect: "TOU cost",
    probe: async () => (await meterCosts()).all.tou,
  },
  "tariff.periods.ulo": {
    value: (cur: { rules: { fromHour: number; period: string }[] }) => ({
      ...cur,
      rules: cur.rules.map((r) =>
        r.period === "ultra_low" && r.fromHour === 23 ? { ...r, fromHour: 21 } : r,
      ),
    }),
    effect: "ULO cost",
    probe: async () => (await meterCosts()).all.ulo,
  },
  "tariff.summer": {
    value: () => ({ from: 1, to: 4 }),
    effect: "TOU cost (summer periods apply)",
    probe: async () => (await meterCosts()).all.tou,
  },
  "tariff.tierThresholds": {
    value: () => ({ winter: 100, summer: 100 }),
    effect: "tiered cost",
    probe: async () => (await meterCosts()).all.tiered,
  },
  "tariff.oer": {
    value: (cur: { percent: number }[]) => cur.map((r) => ({ ...r, percent: 0 })),
    effect: "the coach-house statement (rebate)",
    probe: coach,
  },
  "tariff.hst": {
    value: (cur: { percent: number }[]) => cur.map((r) => ({ ...r, percent: 5 })),
    effect: "the coach-house statement (HST)",
    probe: coach,
  },
  "holidays.extra": {
    value: () => [{ date: "2026-01-14", name: "Test day" }],
    effect: "TOU cost (the day is off-peak) and the holiday list",
    probe: async () => [(await meterCosts()).all.tou, await get("/api/holidays?from=2026&to=2026")],
  },
  "holidays.removed": {
    value: () => ["2026-02-16"],
    effect: "TOU cost (Family Day is priced as a weekday) and the holiday list",
    probe: async () => [(await meterCosts()).all.tou, await get("/api/holidays?from=2026&to=2026")],
  },
  "plans.completeThreshold": {
    value: () => 0.5,
    effect: "which clamp months count as complete",
    probe: async () =>
      (await get(`/api/analytics/costs?sensor=${clampId}`)).comparison.months.map(
        (m: { month: string; incomplete: boolean }) => [m.month, m.incomplete],
      ),
  },
  "coach.fixedCharge": {
    value: () => ({ mode: "kwh_share", percent: null }),
    effect: "the coach-house statement (fixed charge share)",
    probe: coach,
  },
  "coach.gapEstimation": {
    value: () => true,
    effect: "the coach-house statement (estimated gap hours)",
    probe: coach,
  },
  "coach.rates": {
    value: () => ({ deliveryFixedPerDay: 2, deliveryCentsPerKwh: 9, regulatoryCentsPerKwh: 1 }),
    effect: "the coach-house statement (delivery rates)",
    probe: coach,
  },
  "delivery.rateClass": {
    value: () => "R2",
    effect: "the coach-house statement (delivery table, clamp alone)",
    probe: efergyCoach,
    efergy: true,
  },
  "delivery.rates": {
    // Transmission, not distribution: R1's service charge alone is over the DRP cap, so its
    // distribution ¢/kWh rightly adds nothing.
    value: (cur: Json[]) =>
      cur.map((r) => ({
        ...r,
        transmissionNetworkCentsPerKwh: (r.transmissionNetworkCentsPerKwh as number) + 1,
      })),
    effect: "the coach-house statement (delivery table, clamp alone)",
    probe: efergyCoach,
    efergy: true,
  },
  "account.plan": {
    value: () => "ulo",
    effect: "the coach-house statement (plan the energy is priced on)",
    probe: coach,
  },
  "backup.nightly": {
    value: () => false,
    effect: "whether the nightly backup runs",
    probe: () => runNightly(app.ops, nextDay()) !== null,
  },
  "backup.hour": {
    value: () => 5,
    effect: "the hour the nightly backup runs",
    probe: () => runNightly(app.ops, nextDay("03:04")) !== null,
  },
  "backup.keep": {
    value: () => 1,
    effect: "how many nightly backups are kept",
    probe: nightlyKeptAfterRun,
  },
  "logs.retentionDays": {
    value: () => 3,
    effect: "which log files are kept (by age)",
    probe: logFilesAfterPrune,
  },
  "logs.maxMb": {
    value: () => 10,
    effect: "which log files are kept (by size)",
    probe: logFilesAfterPrune,
  },
  "statements.issuerName": {
    value: () => "Sample Landlord",
    effect: "the statement preview issuer name",
    probe: async () => {
      await put("statements.tenantName", "Sample Tenant");
      const draft = await app.inject({
        method: "POST",
        url: "/api/statements",
        headers: s.headers,
        payload: { kind: "month", from: "2026-01-01", to: "2026-01-31" },
      });
      expect(draft.statusCode).toBe(201);
      const id = draft.json().id as number;
      const prev = await app.inject({
        url: `/api/statements/${id}/preview`,
        headers: s.headers,
      });
      await app.inject({ method: "DELETE", url: `/api/statements/${id}`, headers: s.headers });
      return prev.json().doc?.issuer?.name ?? prev.body;
    },
  },
  "statements.issuerAddress": {
    value: () => "1 Sample Street",
    effect: "the statement preview issuer address",
    probe: async () => (await statementPreviewIssuer()).address,
  },
  "statements.issuerContact": {
    value: () => "landlord@example.test",
    effect: "the statement preview issuer contact",
    probe: async () => (await statementPreviewIssuer()).contact,
  },
  "statements.tenantName": {
    value: () => "Sample Tenant Two",
    effect: "the statement preview tenant name",
    probe: async () => {
      await put("statements.issuerName", "Sample Landlord");
      return (await statementPreviewTenant()).name;
    },
  },
  "statements.tenantUnit": {
    value: () => "Coach house",
    effect: "the statement preview tenant unit",
    probe: async () => (await statementPreviewTenant()).unit,
  },
  "statements.tenantAddress": {
    value: () => "1 Sample Street rear",
    effect: "the statement preview tenant address",
    probe: async () => (await statementPreviewTenant()).address,
  },
  "statements.dueDays": {
    value: () => 21,
    effect: "the statement due date",
    probe: async () => (await statementPreview()).dueDate,
  },
  "statements.payment": {
    value: () => "E-transfer to sample@example.test",
    effect: "the statement payment instructions",
    probe: async () => (await statementPreview()).payment,
  },
  "statements.basis": {
    value: () => "Custom basis text for the statement method section.",
    effect: "the statement basis text",
    probe: async () => (await statementPreview()).basis,
  },
  "statements.hstMode": {
    value: () => "charged",
    effect: "how HST is labelled on the statement",
    probe: async () =>
      ((await statementPreview()).lines as { key: string; label: string }[]).find(
        (l) => l.key === "hst",
      )?.label,
  },
  "statements.hstNumber": {
    value: () => "123456789RT0001",
    effect: "the HST registration number on the statement",
    probe: async () => {
      await put("statements.hstMode", "charged");
      return ((await statementPreview()).lines as { key: string; label: string }[]).find(
        (l) => l.key === "hst",
      )?.label;
    },
  },
  "statements.prefix": {
    value: () => "ZZ",
    effect: "the draft statement number prefix",
    probe: async () => (await statementPreview()).number?.slice(0, 2),
  },
};

/**
 * Live statement preview document (creates and deletes a throwaway draft). Does not overwrite
 * the setting under test — only fills blank issuer/tenant names needed to build a doc.
 */
async function statementPreview() {
  const issuer = await current("statements.issuerName");
  const tenant = await current("statements.tenantName");
  if (!issuer) await put("statements.issuerName", "Sample Landlord");
  if (!tenant) await put("statements.tenantName", "Sample Tenant");
  const draft = await app.inject({
    method: "POST",
    url: "/api/statements",
    headers: s.headers,
    payload: { kind: "month", from: "2026-01-01", to: "2026-01-31" },
  });
  expect(draft.statusCode, draft.body).toBe(201);
  const id = draft.json().id as number;
  const prev = await app.inject({ url: `/api/statements/${id}/preview`, headers: s.headers });
  expect(prev.statusCode, prev.body).toBe(200);
  await app.inject({ method: "DELETE", url: `/api/statements/${id}`, headers: s.headers });
  return prev.json().doc as {
    issuer: { name: string; address: string; contact: string };
    tenant: { name: string; unit: string; address: string };
    dueDate: string;
    payment: string;
    basis: string;
    number: string;
    lines: { key: string; label: string }[];
  };
}
const statementPreviewIssuer = async () => (await statementPreview()).issuer;
const statementPreviewTenant = async () => (await statementPreview()).tenant;

beforeAll(async () => {
  ({ app } = await makeApp());
  s = await setupAdmin(app);
  await upload(app, s, [
    { name: "HH.CSV", bytes: fixture("HH.CSV") },
    { name: "gb.xml", bytes: fixture("green-button.synthetic.xml") },
  ]);
  const sensors = (await get("/api/sensors")).sensors;
  meterId = sensors.find((x: { kind: string }) => x.kind === "meter").id;
  clampId = sensors.find((x: { kind: string }) => x.kind === "ct").id;
  await app.inject({
    method: "POST",
    url: `/api/sensors/${clampId}/clock`,
    headers: s.headers,
    payload: { clockMode: "fixed_offset", clockOffsetMinutes: -240 },
  });

  const e = await makeApp();
  efergy = { app: e.app, s: await setupAdmin(e.app) };
  await upload(efergy.app, efergy.s, [{ name: "HH.CSV", bytes: fixture("HH.CSV") }]);
}, 30_000);

describe("every setting changes some output (no-op audit)", () => {
  it("has a case for every setting key", () => {
    expect(Object.keys(CASES).sort()).toEqual([...SETTING_KEYS].sort());
  });

  for (const key of SETTING_KEYS) {
    const c = CASES[key];
    it(`${key} changes ${c.effect}`, async () => {
      const on = c.efergy ? efergy : { app, s };
      const before = await c.probe();
      await put(key, c.value((await current(key, on)) as never), on);
      const after = await c.probe();
      await put(key, null, on);
      expect(after).not.toEqual(before);
    });
  }
});

/** Settings → Sensors: each field the card shows changes what's derived from that sensor. */
describe("every sensor field in Settings → Sensors changes some output (no-op audit)", () => {
  type Fields = { name?: string; settings?: Record<string, unknown> };
  const patch = async (on: { app: App; s: Session }, id: number, body: Fields) => {
    const r = await on.app.inject({
      method: "PATCH",
      url: `/api/sensors/${id}`,
      headers: on.s.headers,
      payload: body,
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json();
  };
  const efergyGet = async (url: string) =>
    (await efergy.app.inject({ url, headers: efergy.s.headers })).json();
  const efergyClamp = async () =>
    (await efergyGet("/api/sensors")).sensors.find((x: { kind: string }) => x.kind === "ct");
  const quality = async () => {
    const q = await efergyGet(`/api/quality/summary?sensor=${(await efergyClamp()).id}`);
    return { overview: q.overview, groups: q.groups };
  };
  const costs = async (layer = "raw") =>
    (await efergyGet(`/api/analytics/costs?sensor=${(await efergyClamp()).id}&layer=${layer}`))
      .comparison.all;

  /** Field → a different value and what it should change (the clamp-alone instance). */
  const FIELDS: Record<string, { change: Fields; probe: () => Promise<unknown> }> = {
    name: {
      change: { name: "Coach house clamp" },
      probe: async () =>
        (await efergyGet(`/api/analytics/costs?sensor=${(await efergyClamp()).id}`)).sensor.name,
    },
    clockMode: {
      change: { settings: { clockMode: "fixed_offset", clockOffsetMinutes: -240 } },
      probe: () => costs(),
    },
    calibrationFactor: {
      change: { settings: { calibrationFactor: 1.1 } },
      probe: () => costs("calibrated"),
    },
    dropoutMinHours: { change: { settings: { dropoutMinHours: 1000 } }, probe: quality },
    edgeFactor: { change: { settings: { edgeFactor: 5 } }, probe: quality },
    outlierK: { change: { settings: { outlierK: 1 } }, probe: quality },
    serviceAmps: { change: { settings: { serviceAmps: 5 } }, probe: quality },
  };

  for (const [field, c] of Object.entries(FIELDS)) {
    it(`${field} changes what's derived from the sensor`, async () => {
      const clamp = await efergyClamp();
      const before = await c.probe();
      await patch(efergy, clamp.id, c.change);
      const after = await c.probe();
      await patch(efergy, clamp.id, { name: clamp.name, settings: clamp.settings });
      expect(after).not.toEqual(before);
      expect(await c.probe()).toEqual(before);
    });
  }
});
