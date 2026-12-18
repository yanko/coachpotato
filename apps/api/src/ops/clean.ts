/**
 * EFC-11: two kinds of clean slate, each previewed from the live database before it runs.
 * - Clear data, keep settings: imported files, readings, bills, conflicts and overrides go;
 *   sensors (with their clocks), settings, tariff and delivery tables, users and logs stay.
 * - Reset everything: data and settings go back to defaults; users and the audit log stay.
 * Both take a backup first and write the kept / reverted list into the audit row.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { clockLabel, clockOf } from "@coachpotato/core";
import { SensorSettings, type SettingKey } from "@coachpotato/schema";
import { eq } from "drizzle-orm";
import { writeAudit } from "../audit.ts";
import {
  actualBills,
  importConflicts,
  qualityIssues,
  rateSources,
  rateTemplateVersions,
  rawRows,
  readingOverrides,
  readings,
  sensors,
  settings,
  sourceFiles,
  statements,
  tariffPrices,
} from "../db/schema.ts";
import { sensorSettings } from "../ingest/derive.ts";
import {
  allSettings,
  ensureTariffSeeds,
  getSetting,
  SETTING_DEFAULTS,
  tariffRows,
} from "../settings.ts";
import { type AuditCtx, createBackup, type OpsContext, OpsError } from "./index.ts";

/** Plain names for the settings a confirmation lists. */
const LABELS: Record<SettingKey, string> = {
  "instance.name": "Instance name",
  "tariff.periods.tou": "TOU periods",
  "tariff.periods.ulo": "ULO periods",
  "tariff.summer": "Summer months",
  "tariff.tierThresholds": "Tier thresholds",
  "tariff.oer": "Ontario Electricity Rebate",
  "tariff.hst": "HST",
  "holidays.extra": "Extra holidays",
  "holidays.removed": "Removed holidays",
  "plans.completeThreshold": "Complete-month threshold",
  "coach.fixedCharge": "Coach house fixed charge",
  "coach.gapEstimation": "Clamp gaps",
  "coach.rates": "Coach house rates",
  "delivery.rateClass": "Rate class",
  "delivery.rates": "Delivery rates",
  "account.plan": "Account plan",
  "backup.nightly": "Nightly backup",
  "backup.hour": "Backup hour",
  "backup.keep": "Backups kept",
  "logs.retentionDays": "Log retention",
  "logs.maxMb": "Log size limit",
  "statements.issuerName": "Statement issuer name",
  "statements.issuerAddress": "Statement issuer address",
  "statements.issuerContact": "Statement issuer contact",
  "statements.tenantName": "Statement tenant name",
  "statements.tenantUnit": "Statement tenant unit",
  "statements.tenantAddress": "Statement tenant address",
  "statements.dueDays": "Statement due days",
  "statements.payment": "Statement payment instructions",
  "statements.basis": "Statement basis",
  "statements.hstMode": "Statement HST mode",
  "statements.hstNumber": "Statement HST number",
  "statements.prefix": "Statement number prefix",
};

const FIXED: Record<string, string> = {
  not_included: "Not included (shown separately)",
  kwh_share: "By kWh share",
  half: "Half",
  fixed_percent: "Fixed percent",
  none: "None",
};

/** A setting's value as a short phrase. */
export function settingText(key: SettingKey, v: unknown): string {
  switch (key) {
    case "coach.gapEstimation":
      return v ? "Estimate" : "Leave out";
    case "coach.fixedCharge": {
      const f = v as { mode: string; percent: number | null };
      return f.mode === "fixed_percent" ? `${f.percent} %` : (FIXED[f.mode] ?? f.mode);
    }
    case "coach.rates": {
      const r = v as {
        deliveryFixedPerDay: number;
        deliveryCentsPerKwh: number;
        regulatoryCentsPerKwh: number;
      } | null;
      return r
        ? `$${r.deliveryFixedPerDay}/day + ${r.deliveryCentsPerKwh} ¢/kWh, regulatory ${r.regulatoryCentsPerKwh} ¢/kWh`
        : "From the bills or the published table";
    }
    case "account.plan":
      return String(v).toUpperCase();
    case "logs.retentionDays":
      return `${v} days`;
    case "logs.maxMb":
      return `${v} MB`;
    case "backup.nightly":
      return v ? "On" : "Off";
    case "backup.hour":
      return `${String(v).padStart(2, "0")}:00`;
    case "plans.completeThreshold":
      return `${Math.round((v as number) * 100)} %`;
    case "statements.dueDays":
      return `${v} days`;
    case "statements.hstMode":
      return v === "charged" ? "Charged" : "Pass-through";
    case "statements.issuerName":
    case "statements.issuerAddress":
    case "statements.issuerContact":
    case "statements.tenantName":
    case "statements.tenantUnit":
    case "statements.tenantAddress":
    case "statements.payment":
    case "statements.hstNumber":
      return v ? "set" : "not set";
    case "delivery.rates":
    case "tariff.oer":
    case "tariff.hst":
    case "holidays.extra":
    case "holidays.removed":
      return `${(v as unknown[]).length} rows`;
    default:
      return typeof v === "string" || typeof v === "number" ? String(v) : JSON.stringify(v);
  }
}

export interface KeptItem {
  label: string;
  value: string;
}
export interface RevertItem {
  label: string;
  current: string;
  default: string;
}

const countOf = (ctx: OpsContext, table: string) =>
  (ctx.handle.db.$client.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

function dataCounts(ctx: OpsContext) {
  return {
    files: countOf(ctx, "source_files"),
    readings: countOf(ctx, "readings"),
    rawRows: countOf(ctx, "raw_rows"),
    bills: countOf(ctx, "actual_bills"),
    conflicts: countOf(ctx, "import_conflicts"),
    qualityIssues: countOf(ctx, "quality_issues"),
    overrides: countOf(ctx, "reading_overrides"),
    statementDrafts: (
      ctx.handle.db.$client
        .prepare(`SELECT count(*) AS n FROM statements WHERE status = 'draft'`)
        .get() as { n: number }
    ).n,
  };
}

const DEFAULT_SENSOR = SensorSettings.parse({});

/** Every sensor setting that differs from the default, as "Efergy 000000 clock → UTC−04:00". */
function sensorItems(ctx: OpsContext): { kept: KeptItem[]; reverted: RevertItem[] } {
  const kept: KeptItem[] = [];
  const reverted: RevertItem[] = [];
  for (const s of ctx.handle.db.select().from(sensors).all()) {
    const set = sensorSettings(s.settingsJson);
    if (s.kind === "ct") {
      const label = `Clock: ${s.name}`;
      const now = clockLabel(clockOf(set));
      kept.push({ label, value: now });
      const def = clockLabel(clockOf(DEFAULT_SENSOR));
      if (now !== def) reverted.push({ label, current: now, default: def });
    }
    for (const [k, v] of Object.entries(set)) {
      if (k === "clockMode" || k === "clockOffsetMinutes") continue;
      const d = (DEFAULT_SENSOR as Record<string, unknown>)[k];
      if (JSON.stringify(v) === JSON.stringify(d)) continue;
      kept.push({ label: `${s.name}: ${k}`, value: String(v) });
      reverted.push({ label: `${s.name}: ${k}`, current: String(v), default: String(d) });
    }
  }
  return { kept, reverted };
}

/** Tariff price rows someone edited (the seeds are written by "seed"). */
function editedTariffRows(ctx: OpsContext) {
  return tariffRows(ctx.handle.db).filter((r) => r.updatedBy !== "seed");
}

/** Delivery-rate rows that aren't the seeds. */
function editedDeliveryRows(ctx: OpsContext) {
  const seeds = new Set(SETTING_DEFAULTS["delivery.rates"].map((r) => JSON.stringify(r)));
  return getSetting(ctx.handle.db, "delivery.rates").filter((r) => !seeds.has(JSON.stringify(r)));
}

/** Rate sources someone added or edited (the seeds are written by "seed"). */
function editedRateSources(ctx: OpsContext) {
  return ctx.handle.db
    .select()
    .from(rateSources)
    .all()
    .filter((r) => r.updatedBy !== "seed");
}

const ALWAYS_SHOWN: SettingKey[] = [
  "coach.gapEstimation",
  "coach.fixedCharge",
  "coach.rates",
  "delivery.rateClass",
  "account.plan",
  "logs.retentionDays",
];

export function clearDataPreview(ctx: OpsContext) {
  const db = ctx.handle.db;
  const kept: KeptItem[] = [...sensorItems(ctx).kept];
  for (const s of allSettings(db)) {
    if (!s.isDefault || ALWAYS_SHOWN.includes(s.key))
      kept.push({ label: LABELS[s.key], value: settingText(s.key, s.value) });
  }
  for (const r of editedTariffRows(ctx))
    kept.push({
      label: `Tariff ${r.plan.toUpperCase()} from ${r.effectiveFrom}`,
      value: `edited by ${r.updatedBy}`,
    });
  for (const r of editedDeliveryRows(ctx))
    kept.push({ label: `Delivery rates ${r.rateClass} from ${r.effectiveFrom}`, value: "edited" });
  for (const r of editedRateSources(ctx))
    kept.push({ label: `Rate source “${r.name}”`, value: `template v${r.version}` });
  kept.push({ label: "Users", value: String(countOf(ctx, "users")) });
  kept.push({ label: "Audit log", value: `${countOf(ctx, "audit_log")} entries` });
  const issued = (
    ctx.handle.db.$client
      .prepare(`SELECT count(*) AS n FROM statements WHERE status != 'draft'`)
      .get() as { n: number }
  ).n;
  if (issued > 0) kept.push({ label: "Issued statements", value: String(issued) });
  return { deleted: dataCounts(ctx), kept };
}

export function resetAllPreview(ctx: OpsContext) {
  const db = ctx.handle.db;
  const reverted: RevertItem[] = [...sensorItems(ctx).reverted];
  for (const s of allSettings(db)) {
    if (s.isDefault) continue;
    reverted.push({
      label: LABELS[s.key],
      current: settingText(s.key, s.value),
      default: settingText(s.key, SETTING_DEFAULTS[s.key]),
    });
  }
  for (const r of editedTariffRows(ctx))
    reverted.push({
      label: `Tariff ${r.plan.toUpperCase()} from ${r.effectiveFrom}`,
      current: `edited by ${r.updatedBy}`,
      default: "published seed",
    });
  for (const r of editedRateSources(ctx))
    reverted.push({
      label: `Rate source “${r.name}”`,
      current: `edited by ${r.updatedBy} (template v${r.version})`,
      default: "the seed sources",
    });
  return {
    deleted: { ...dataCounts(ctx), sensors: countOf(ctx, "sensors") },
    reverted,
    kept: [
      { label: "Users", value: String(countOf(ctx, "users")) },
      { label: "Audit log", value: `${countOf(ctx, "audit_log")} entries` },
      ...(() => {
        const issued = (
          ctx.handle.db.$client
            .prepare(`SELECT count(*) AS n FROM statements WHERE status != 'draft'`)
            .get() as { n: number }
        ).n;
        return issued > 0 ? [{ label: "Issued statements", value: String(issued) }] : [];
      })(),
    ],
    instanceName: getSetting(db, "instance.name"),
  };
}

function wipeData(ctx: OpsContext, alsoSensors: boolean) {
  const db = ctx.handle.db;
  db.transaction((tx) => {
    tx.delete(readingOverrides).run();
    tx.delete(importConflicts).run();
    tx.delete(qualityIssues).run();
    tx.delete(readings).run();
    tx.delete(rawRows).run();
    tx.delete(actualBills).run();
    tx.delete(sourceFiles).run();
    // TS-10: issued / void statements stay; drafts go with the data wipe.
    tx.delete(statements).where(eq(statements.status, "draft")).run();
    if (alsoSensors) tx.delete(sensors).run();
  });
  // The archive of imported files goes too (the backup keeps a copy).
  rmSync(join(ctx.configDir, "raw"), { recursive: true, force: true });
}

export function clearData(ctx: OpsContext, audit: AuditCtx) {
  const preview = clearDataPreview(ctx);
  const safety = createBackup(ctx, "pre_clear_data", audit);
  wipeData(ctx, false);
  const result = { safetyBackup: safety.filename, deleted: preview.deleted, kept: preview.kept };
  writeAudit(ctx.handle.db, {
    ...audit,
    action: "system.clear_data",
    entityType: "database",
    after: result,
  });
  return result;
}

export function resetAll(ctx: OpsContext, confirm: string, audit: AuditCtx) {
  const preview = resetAllPreview(ctx);
  if (confirm.trim() !== preview.instanceName)
    throw new OpsError(`Type the instance name (“${preview.instanceName}”) to confirm.`);
  const safety = createBackup(ctx, "pre_reset_all", audit);
  wipeData(ctx, true);
  const db = ctx.handle.db;
  db.transaction((tx) => {
    tx.delete(settings).run();
    tx.delete(tariffPrices).run();
    tx.delete(rateTemplateVersions).run();
    tx.delete(rateSources).run();
  });
  ensureTariffSeeds(db);
  const result = {
    safetyBackup: safety.filename,
    deleted: preview.deleted,
    reverted: preview.reverted,
    kept: preview.kept,
  };
  writeAudit(db, { ...audit, action: "system.reset_all", entityType: "database", after: result });
  return result;
}
