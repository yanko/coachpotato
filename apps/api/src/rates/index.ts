/**
 * Rate sources, templates, Test, Check and Apply (SPEC §4.15). Fetching happens only in `testSource`
 * and `checkRates`, which only the admin routes call, on a click.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  type DeliveryRateRow,
  type EndRule,
  hasRateChanges,
  type ParseResult,
  type ProposedRow,
  planRateChanges,
  type RateChange,
  type RateTemplate,
  type StoredPriceRow,
} from "@coachpotato/core";
import { RateTemplate as RateTemplateZ, SETTINGS } from "@coachpotato/schema";
import { asc, desc, eq } from "drizzle-orm";
import { type Actor, writeAudit } from "../audit.ts";
import type { Db } from "../db/index.ts";
import { rateSources, rateTemplateVersions, settings, tariffPrices } from "../db/schema.ts";
import { getSetting, tariffRows } from "../settings.ts";
import { type FetchOptions, FetchRefused, safeFetch } from "./fetch.ts";
import { PARSE_TIMEOUT_MS, parseInWorker } from "./sandbox.ts";

export type AuditCtx = { actor: Actor; ip?: string; requestId?: string };

export class RateError extends Error {
  readonly status: number;
  constructor(message: string, status = 422) {
    super(message);
    this.status = status;
  }
}

const now = () => new Date().toISOString();
const who = (a: AuditCtx) => a.actor.name ?? a.actor.type;

// ── Sources and template versions ──────────────────────────────────────────────────────────

export { ensureRateSourceSeeds } from "./seed.ts";

export interface SourceView {
  id: number;
  name: string;
  url: string;
  enabled: boolean;
  version: number;
  template: RateTemplate;
  versions: {
    version: number;
    savedAt: string;
    savedBy: string;
    note: string | null;
    template: RateTemplate;
  }[];
  updatedAt: string;
  updatedBy: string;
}

function templateOf(db: Db, sourceId: number, version: number): RateTemplate {
  const v = db
    .select()
    .from(rateTemplateVersions)
    .where(eq(rateTemplateVersions.sourceId, sourceId))
    .all()
    .find((r) => r.version === version);
  if (!v) throw new RateError(`Template version ${version} not found`, 404);
  return JSON.parse(v.templateJson) as RateTemplate;
}

export function listSources(db: Db): SourceView[] {
  return db
    .select()
    .from(rateSources)
    .orderBy(asc(rateSources.id))
    .all()
    .map((s) => ({
      id: s.id,
      name: s.name,
      url: s.url,
      enabled: s.enabled,
      version: s.version,
      template: templateOf(db, s.id, s.version),
      versions: db
        .select()
        .from(rateTemplateVersions)
        .where(eq(rateTemplateVersions.sourceId, s.id))
        .orderBy(desc(rateTemplateVersions.version))
        .all()
        .map((v) => ({
          version: v.version,
          savedAt: v.savedAt,
          savedBy: v.savedBy,
          note: v.note,
          template: JSON.parse(v.templateJson) as RateTemplate,
        })),
      updatedAt: s.updatedAt,
      updatedBy: s.updatedBy,
    }));
}

export function sourceView(db: Db, id: number): SourceView {
  const s = listSources(db).find((x) => x.id === id);
  if (!s) throw new RateError("No such rate source", 404);
  return s;
}

/** Validates a template; throws a RateError naming every problem. */
export function validTemplate(input: unknown): RateTemplate {
  const r = RateTemplateZ.safeParse(input);
  if (!r.success)
    throw new RateError(
      `The template isn't valid: ${r.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ")}`,
    );
  return r.data as RateTemplate;
}

export function createSource(
  db: Db,
  e: { name: string; url: string; enabled: boolean },
  template: unknown,
  a: AuditCtx,
): SourceView {
  const t = validTemplate(template);
  const at = now();
  const id = db.transaction((tx) => {
    const row = tx
      .insert(rateSources)
      .values({ ...e, version: 1, createdAt: at, updatedAt: at, updatedBy: who(a) })
      .returning()
      .get();
    tx.insert(rateTemplateVersions)
      .values({
        sourceId: row.id,
        version: 1,
        templateJson: JSON.stringify(t),
        savedAt: at,
        savedBy: who(a),
        note: null,
      })
      .run();
    return row.id;
  });
  const view = sourceView(db, id);
  writeAudit(db, {
    ...a,
    action: "rates.source.create",
    entityType: "rate_sources",
    entityId: id,
    after: view,
  });
  return view;
}

export function updateSource(
  db: Db,
  id: number,
  e: { name: string; url: string; enabled: boolean },
  a: AuditCtx,
): SourceView {
  const before = sourceView(db, id);
  db.update(rateSources)
    .set({ ...e, updatedAt: now(), updatedBy: who(a) })
    .where(eq(rateSources.id, id))
    .run();
  const after = sourceView(db, id);
  writeAudit(db, {
    ...a,
    action: "rates.source.update",
    entityType: "rate_sources",
    entityId: id,
    before: { name: before.name, url: before.url, enabled: before.enabled },
    after: { name: after.name, url: after.url, enabled: after.enabled },
  });
  return after;
}

export function deleteSource(db: Db, id: number, a: AuditCtx): void {
  const before = sourceView(db, id);
  db.transaction((tx) => {
    tx.delete(rateTemplateVersions).where(eq(rateTemplateVersions.sourceId, id)).run();
    tx.delete(rateSources).where(eq(rateSources.id, id)).run();
  });
  writeAudit(db, {
    ...a,
    action: "rates.source.delete",
    entityType: "rate_sources",
    entityId: id,
    before,
  });
}

/** Saves a template as the source's next version (also how an old version is restored). */
export function saveTemplate(
  db: Db,
  id: number,
  template: unknown,
  note: string | null,
  a: AuditCtx,
): SourceView {
  const before = sourceView(db, id);
  const t = validTemplate(template);
  const version = (before.versions[0]?.version ?? 0) + 1;
  const at = now();
  db.transaction((tx) => {
    tx.insert(rateTemplateVersions)
      .values({
        sourceId: id,
        version,
        templateJson: JSON.stringify(t),
        savedAt: at,
        savedBy: who(a),
        note,
      })
      .run();
    tx.update(rateSources)
      .set({ version, updatedAt: at, updatedBy: who(a) })
      .where(eq(rateSources.id, id))
      .run();
  });
  writeAudit(db, {
    ...a,
    action: "rates.template.save",
    entityType: "rate_sources",
    entityId: id,
    before: { version: before.version, template: before.template },
    after: { version, template: t, note },
  });
  return sourceView(db, id);
}

// ── Fetch + parse ──────────────────────────────────────────────────────────────────────────

export interface SourceRun {
  sourceId: number | null;
  name: string;
  url: string;
  /** Where the page was finally fetched from (after redirects). */
  fetchedUrl: string | null;
  ok: boolean;
  /** Plain-words failure: fetching, the wrong kind of page, or parse/validation errors. */
  error: string | null;
  parse: Omit<ParseResult, "rows"> | null;
  rows: ProposedRow[];
  effectiveTo: EndRule | null;
}

/** Fetches one page and parses it with `template`. Never throws for page problems. */
export async function runSource(
  src: { id: number | null; name: string; url: string },
  template: RateTemplate,
  fetchOpts: FetchOptions,
  parseTimeoutMs = PARSE_TIMEOUT_MS,
): Promise<SourceRun> {
  const base = {
    sourceId: src.id,
    name: src.name,
    url: src.url,
    fetchedUrl: null,
    parse: null,
    rows: [],
    effectiveTo: null,
  };
  let page: Awaited<ReturnType<typeof safeFetch>>;
  try {
    page = await safeFetch(src.url, fetchOpts);
  } catch (e) {
    const msg = e instanceof FetchRefused ? e.message : `fetch failed: ${(e as Error).message}`;
    return { ...base, ok: false, error: `Couldn't fetch the page: ${msg}` };
  }
  const parsed = await parseInWorker(template, page.contentType, page.body, parseTimeoutMs);
  if ("error" in parsed)
    return {
      ...base,
      fetchedUrl: page.url,
      ok: false,
      error: `The page can't be read: ${parsed.error}`,
    };
  const { result } = parsed;
  const { rows, ...parse } = result;
  const bad = result.checks.filter((c) => !c.ok);
  const error = result.ok
    ? null
    : [...result.errors, ...bad.map((c) => `${c.key} ${c.field}: ${c.problem}`)].join("; ") ||
      "Nothing was parsed";
  return {
    ...base,
    fetchedUrl: page.url,
    ok: result.ok,
    error,
    parse,
    rows,
    effectiveTo: result.effectiveTo,
  };
}

// ── Stored tables, check and apply ─────────────────────────────────────────────────────────

export function storedTables(db: Db): {
  rpp: StoredPriceRow[];
  delivery: DeliveryRateRow[];
  hash: string;
} {
  const rpp: StoredPriceRow[] = tariffRows(db).map((r) => ({
    id: r.id,
    plan: r.plan,
    effectiveFrom: r.effectiveFrom,
    effectiveTo: r.effectiveTo,
    prices: JSON.parse(r.pricesJson),
    verified: r.verified,
    source: r.source,
  }));
  const delivery = getSetting(db, "delivery.rates") as DeliveryRateRow[];
  const hash = createHash("sha256").update(JSON.stringify({ rpp, delivery })).digest("hex");
  return { rpp, delivery, hash };
}

interface StoredCheck {
  id: string;
  at: number;
  checkedOn: string;
  tablesHash: string;
  runs: SourceRun[];
}
const CHECK_TTL_MS = 30 * 60_000;
const checks = new Map<string, StoredCheck>();

function remember(c: StoredCheck) {
  for (const [id, old] of checks) if (Date.now() - old.at > CHECK_TTL_MS) checks.delete(id);
  while (checks.size >= 20) checks.delete(checks.keys().next().value as string);
  checks.set(c.id, c);
}

export interface SourceResult extends SourceRun {
  changes: RateChange[];
  /** True when applying this source would write anything. */
  hasChanges: boolean;
}

function planFor(runs: SourceRun[], checkedOn: string, tables: ReturnType<typeof storedTables>) {
  return planRateChanges(
    runs
      .filter((r) => r.ok)
      .map((r) => ({
        rows: r.rows,
        effectiveTo: r.effectiveTo as EndRule,
        meta: { name: r.name, url: r.url, checkedOn },
      })),
    tables.rpp,
    tables.delivery,
  );
}

const today = () => Temporal.Now.plainDateISO("America/Toronto").toString();

/** "Check for rate updates": fetches every enabled source and diffs it. Saves nothing. */
export async function checkRates(db: Db, fetchOpts: FetchOptions, a: AuditCtx) {
  const sources = listSources(db).filter((s) => s.enabled);
  const runs = await Promise.all(sources.map((s) => runSource(s, s.template, fetchOpts)));
  const tables = storedTables(db);
  const checkedOn = today();
  const results: SourceResult[] = runs.map((r) => {
    const changes = r.ok ? planFor([r], checkedOn, tables).changes : [];
    return { ...r, changes, hasChanges: changes.some((c) => c.kind !== "unchanged") };
  });
  const id = randomUUID();
  remember({ id, at: Date.now(), checkedOn, tablesHash: tables.hash, runs });
  writeAudit(db, {
    ...a,
    action: "rates.check",
    entityType: "rate_sources",
    entityId: id,
    after: {
      sources: results.map((r) => ({
        name: r.name,
        url: r.url,
        ok: r.ok,
        error: r.error,
        changes: r.changes.filter((c) => c.kind !== "unchanged").length,
      })),
    },
  });
  return { checkId: id, checkedOn, sources: results };
}

/** Applies the approved sources of a check. Refused when the tables changed since the check. */
export function applyRates(db: Db, checkId: string, sourceIds: number[], a: AuditCtx) {
  const c = checks.get(checkId);
  if (!c || Date.now() - c.at > CHECK_TTL_MS)
    throw new RateError(
      "This check has expired or is unknown; run Check for rate updates again.",
      409,
    );
  const tables = storedTables(db);
  if (tables.hash !== c.tablesHash)
    throw new RateError(
      "Prices or delivery rates changed since this check; run it again before applying.",
      409,
    );
  const chosen = c.runs.filter((r) => r.sourceId !== null && sourceIds.includes(r.sourceId));
  const failed = chosen.filter((r) => !r.ok);
  if (failed.length)
    throw new RateError(
      `Not applied: ${failed.map((r) => r.name).join(", ")} didn't parse completely.`,
    );
  if (!chosen.length) throw new RateError("Pick at least one source to apply.");
  const plan = planFor(chosen, c.checkedOn, tables);
  if (!hasRateChanges(plan))
    throw new RateError("Nothing to apply: the stored rates already match.");
  const at = now();
  const by = who(a);
  db.transaction((tx) => {
    for (const r of plan.nextRpp) {
      const values = {
        plan: r.plan,
        effectiveFrom: r.effectiveFrom,
        effectiveTo: r.effectiveTo,
        pricesJson: JSON.stringify(r.prices),
        verified: r.verified,
        source: r.source,
      };
      const old = r.id === null ? undefined : tables.rpp.find((x) => x.id === r.id);
      if (!old)
        tx.insert(tariffPrices)
          .values({ ...values, updatedAt: at, updatedBy: by })
          .run();
      else if (JSON.stringify(old) !== JSON.stringify(r))
        tx.update(tariffPrices)
          .set({ ...values, updatedAt: at, updatedBy: by })
          .where(eq(tariffPrices.id, r.id as number))
          .run();
    }
    if (JSON.stringify(plan.nextDelivery) !== JSON.stringify(tables.delivery)) {
      // Same validation as an edit in Settings → Delivery rates.
      const json = JSON.stringify(SETTINGS["delivery.rates"].parse(plan.nextDelivery));
      tx.insert(settings)
        .values({ key: "delivery.rates", valueJson: json, updatedAt: at, updatedBy: by })
        .onConflictDoUpdate({
          target: settings.key,
          set: { valueJson: json, updatedAt: at, updatedBy: by },
        })
        .run();
    }
    writeAudit(db, {
      ...a,
      action: "rates.apply",
      entityType: "rate_sources",
      entityId: checkId,
      after: {
        sources: chosen.map((r) => ({ name: r.name, url: r.url })),
        changes: plan.changes.filter((ch) => ch.kind !== "unchanged"),
      },
    });
  });
  checks.delete(checkId);
  return { applied: plan.changes.filter((ch) => ch.kind !== "unchanged") };
}

/** Test-only: forget stored checks. */
export const clearRateChecks = () => checks.clear();
