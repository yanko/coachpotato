/** Dry-run and commit of one uploaded file (ING-4..6). */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  analyzeHourly,
  computeDelta,
  describeDelta,
  type Granularity,
  type ImportDelta,
  previewDelta,
} from "@coachpotato/core";
import { SensorSettings } from "@coachpotato/schema";
import { and, count, eq, inArray, max } from "drizzle-orm";
import { type AuditEntry, writeAudit } from "../audit.ts";
import type { Db } from "../db/index.ts";
import { importConflicts, readings, sensors, sourceFiles } from "../db/schema.ts";
import { describeMoves, diffMoves, type ImportMoves, monthFigures } from "../moves.ts";
import { deriveSensor, KWH_EPSILON } from "./derive.ts";
import { type ParsedUpload, parseUpload, RefusedFileError, UploadError } from "./parse.ts";

export { UploadError };

export interface ImportDiff {
  rows: number;
  /** Keys after collapsing in-file duplicates. */
  keys: number;
  new: number;
  identical: number;
  conflicting: number;
  /** Keys with more than one row inside this file. */
  duplicatesInFile: number;
  /** Hourly CT files only: hours in transmitter dropouts / gaps within the file's range. */
  dropoutHours: number | null;
  gapHours: number | null;
}

export interface ImportResult {
  filename: string;
  sha256: string;
  status: "dry_run" | "imported" | "already_imported" | "rejected";
  kind?: ParsedUpload["kind"];
  granularity?: Granularity;
  sensors?: string[];
  range?: { start: string; end: string };
  diff?: ImportDiff;
  skippedRows?: number;
  errors?: { line: number; message: string }[];
  sourceFileId?: number;
  message?: string;
  /** ING-10: what this file adds or changed, per sensor (a dry run's is an estimate). */
  delta?: ImportDelta[];
  /** The delta as plain sentences, one per sensor. */
  summary?: string;
  /** EFC-9: past months whose coach-house cost or kWh this import changed, and why. */
  moved?: ImportMoves["moved"];
  /** Months the import added (counted, not listed as moved). */
  newMonths?: string[];
  /** First conflicting keys, so the dry run can show examples. */
  conflictSamples?: { sensor: string; periodKey: string; existing: number; incoming: number }[];
}

export interface ImportOptions {
  configDir: string;
  filename: string;
  bytes: Uint8Array;
  sensor?: string;
  dryRun: boolean;
  audit: Omit<AuditEntry, "action" | "entityType" | "entityId" | "before" | "after">;
}

export const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

const safeName = (n: string) => n.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-120) || "upload";

function onlyCtSensor(db: Db): string | undefined {
  const cts = db
    .select({ ext: sensors.externalId })
    .from(sensors)
    .where(eq(sensors.kind, "ct"))
    .all();
  return cts.length === 1 ? cts[0]?.ext : undefined;
}

function diffAgainstDb(
  db: Db,
  p: ParsedUpload,
): Pick<ImportResult, "diff" | "conflictSamples" | "delta" | "summary"> {
  const grouped = new Map<string, { sensor: string; key: string; values: number[] }>();
  for (const r of p.rows) {
    const k = `${r.sensorExternalId}\u0000${r.periodKey}`;
    const g = grouped.get(k);
    if (g) g.values.push(r.kwh);
    else grouped.set(k, { sensor: r.sensorExternalId, key: r.periodKey, values: [r.kwh] });
  }
  const existing = new Map<string, number>();
  const ext = [...new Set(p.rows.map((r) => r.sensorExternalId))];
  if (ext.length) {
    const rows = db
      .select({ ext: sensors.externalId, key: readings.periodKey, kwh: readings.kwh })
      .from(readings)
      .innerJoin(sensors, eq(sensors.id, readings.sensorId))
      .where(and(inArray(sensors.externalId, ext), eq(readings.granularity, p.granularity)))
      .all();
    for (const r of rows) existing.set(`${r.ext}\u0000${r.key}`, r.kwh);
  }
  const diff: ImportDiff = {
    rows: p.rows.length,
    keys: grouped.size,
    new: 0,
    identical: 0,
    conflicting: 0,
    duplicatesInFile: 0,
    dropoutHours: null,
    gapHours: null,
  };
  const conflictSamples: NonNullable<ImportResult["conflictSamples"]> = [];
  for (const [k, g] of grouped) {
    if (g.values.length > 1) diff.duplicatesInFile++;
    const incoming = g.values.at(-1) ?? 0;
    const old = existing.get(k);
    if (old === undefined) diff.new++;
    else if (g.values.some((v) => Math.abs(v - old) <= KWH_EPSILON)) diff.identical++;
    else {
      diff.conflicting++;
      if (conflictSamples.length < 20) {
        conflictSamples.push({ sensor: g.sensor, periodKey: g.key, existing: old, incoming });
      }
    }
  }
  if (p.granularity === "hour" && p.sensorKind === "ct" && p.rows.length) {
    const dq = analyzeHourly(p.rows.map((r) => ({ deviceText: r.periodKey, kwh: r.kwh })));
    diff.dropoutHours = dq.hours.filter((h) => h.cls === "dropout").length;
    diff.gapHours = dq.hours.filter((h) => h.cls === "gap").length;
  }
  const delta = ext.sort().map((s) => {
    const stored = new Map<string, number>();
    const incoming = new Map<string, number[]>();
    for (const [k, v] of existing)
      if (k.startsWith(`${s}\u0000`)) stored.set(k.slice(s.length + 1), v);
    for (const g of grouped.values()) if (g.sensor === s) incoming.set(g.key, g.values);
    return previewDelta(s, p.granularity, stored, incoming);
  });
  return { diff, conflictSamples, delta, summary: delta.map(describeDelta).join(" ") };
}

/** A sensor's stored readings for one granularity, and its conflict count (ING-10). */
function snapshot(db: Db, sensorId: number, granularity: Granularity) {
  const m = new Map<string, number>();
  for (const r of db
    .select({ k: readings.periodKey, kwh: readings.kwh })
    .from(readings)
    .where(and(eq(readings.sensorId, sensorId), eq(readings.granularity, granularity)))
    .all())
    m.set(r.k, r.kwh);
  const c =
    db
      .select({ n: count() })
      .from(importConflicts)
      .where(
        and(eq(importConflicts.sensorId, sensorId), eq(importConflicts.granularity, granularity)),
      )
      .get()?.n ?? 0;
  return { m, c };
}

export async function importFile(db: Db, o: ImportOptions): Promise<ImportResult> {
  const hash = sha256(o.bytes);
  const base: ImportResult = { filename: o.filename, sha256: hash, status: "dry_run" };
  const auditBase = { ...o.audit, entityType: "source_file" };

  const prior = db.select().from(sourceFiles).where(eq(sourceFiles.sha256, hash)).get();
  if (prior) {
    const r: ImportResult = {
      ...base,
      status: "already_imported",
      sourceFileId: prior.id,
      message: `Identical file already imported as #${prior.id} (${prior.filename})`,
    };
    if (!o.dryRun)
      writeAudit(db, {
        ...auditBase,
        action: "import.skip_duplicate",
        entityId: prior.id,
        after: { filename: o.filename, sha256: hash },
      });
    return r;
  }

  let parsed: ParsedUpload;
  try {
    parsed = await parseUpload(o.bytes, { sensor: o.sensor, defaultCtSensor: onlyCtSensor(db) });
  } catch (e) {
    if (!(e instanceof UploadError)) throw e;
    // A refused (customer-information) file leaves only its name and the reason: no hash.
    const refused = e instanceof RefusedFileError;
    if (!o.dryRun)
      writeAudit(db, {
        ...auditBase,
        action: refused ? "import.refuse" : "import.reject",
        after: refused
          ? { filename: o.filename, reason: e.message }
          : { filename: o.filename, sha256: hash, reason: e.message },
      });
    return { ...base, ...(refused ? { sha256: "" } : {}), status: "rejected", message: e.message };
  }
  if (parsed.rows.length === 0) {
    const message = "No readings found in the file";
    if (!o.dryRun)
      writeAudit(db, {
        ...auditBase,
        action: "import.reject",
        after: { filename: o.filename, sha256: hash, reason: message },
      });
    return { ...base, status: "rejected", kind: parsed.kind, errors: parsed.errors, message };
  }

  const keys = parsed.rows.map((r) => r.periodKey).sort();
  const sensorExt = [...new Set(parsed.rows.map((r) => r.sensorExternalId))].sort();
  const summary: ImportResult = {
    ...base,
    kind: parsed.kind,
    granularity: parsed.granularity,
    sensors: sensorExt,
    range: { start: keys[0] as string, end: keys.at(-1) as string },
    skippedRows: parsed.skippedRows,
    errors: parsed.errors,
    ...diffAgainstDb(db, parsed),
  };
  if (o.dryRun) return summary;

  // Content-addressed archive, written before the DB commit (an orphan is harmless).
  const archivePath = join("raw", hash.slice(0, 2), `${hash}-${safeName(o.filename)}`);
  mkdirSync(join(o.configDir, "raw", hash.slice(0, 2)), { recursive: true });
  writeFileSync(join(o.configDir, archivePath), o.bytes);

  const now = o.audit.ts ?? new Date().toISOString();
  try {
    const { fileId, delta, moves } = commit(now);
    return {
      ...summary,
      status: "imported",
      sourceFileId: fileId,
      delta,
      moved: moves.moved,
      newMonths: moves.newMonths,
      summary: summaryOf(delta, moves),
    };
  } catch (e) {
    if (!(e instanceof UploadError)) throw e;
    writeAudit(db, {
      ...auditBase,
      action: "import.reject",
      after: { filename: o.filename, sha256: hash, reason: e.message },
    });
    return { ...summary, status: "rejected", message: e.message };
  }

  function commit(now: string): { fileId: number; delta: ImportDelta[]; moves: ImportMoves } {
    return db.transaction((tx) => {
      const sensorIds = new Map<string, number>();
      for (const ext of sensorExt) {
        let s = tx.select().from(sensors).where(eq(sensors.externalId, ext)).get();
        if (!s) {
          s = tx
            .insert(sensors)
            .values({
              externalId: ext,
              kind: parsed.sensorKind,
              name: parsed.sensorKind === "meter" ? "Hydro One meter" : `Efergy ${ext}`,
              settingsJson: JSON.stringify(SensorSettings.parse({})),
              createdAt: now,
            })
            .returning()
            .get();
          writeAudit(db, {
            ...o.audit,
            action: "sensor.create",
            entityType: "sensor",
            entityId: s.id,
            after: { externalId: ext, kind: s.kind, name: s.name },
          });
        } else if (s.kind !== parsed.sensorKind) {
          throw new UploadError(
            `Sensor ${ext} is a ${s.kind} sensor; this file holds ${parsed.sensorKind} data`,
          );
        }
        sensorIds.set(ext, s.id);
      }
      const order =
        (tx
          .select({ m: max(sourceFiles.importOrder) })
          .from(sourceFiles)
          .get()?.m ?? 0) + 1;
      const stats = {
        diff: summary.diff,
        skippedRows: parsed.skippedRows,
        errors: parsed.errors.length,
      };
      const file = tx
        .insert(sourceFiles)
        .values({
          sha256: hash,
          filename: o.filename,
          kind: parsed.kind,
          granularity: parsed.granularity,
          sensorIdsJson: JSON.stringify(sensorExt),
          rangeStart: summary.range?.start ?? "",
          rangeEnd: summary.range?.end ?? "",
          rowCount: parsed.rows.length,
          statsJson: JSON.stringify(stats),
          archivePath,
          importOrder: order,
          importedAt: now,
          importedBy: o.audit.actor.name ?? o.audit.actor.type,
        })
        .returning()
        .get();
      const before = new Map(
        [...sensorIds].map(([ext, id]) => [ext, snapshot(db, id, parsed.granularity)]),
      );
      // The statement is hourly: daily and monthly files can't move it (EFC-9).
      const hourly = parsed.granularity === "hour";
      const figuresBefore = hourly ? monthFigures(db) : {};
      writeParsedRows(db, file.id, parsed, sensorIds);
      for (const id of sensorIds.values()) deriveSensor(db, id, parsed.granularity);
      const delta = [...sensorIds].map(([ext, id]) => {
        const b = before.get(ext) ?? { m: new Map<string, number>(), c: 0 };
        const a = snapshot(db, id, parsed.granularity);
        return computeDelta(ext, parsed.granularity, b.m, a.m, b.c, a.c);
      });
      const moves = hourly
        ? diffMoves(figuresBefore, monthFigures(db))
        : { moved: [], newMonths: [] };
      writeAudit(db, {
        ...auditBase,
        action: "import.commit",
        entityId: file.id,
        after: {
          filename: o.filename,
          sha256: hash,
          kind: parsed.kind,
          granularity: parsed.granularity,
          sensors: sensorExt,
          range: summary.range,
          diff: summary.diff,
          delta,
          moved: moves.moved,
          newMonths: moves.newMonths,
          summary: summaryOf(delta, moves),
        },
      });
      return { fileId: file.id, delta, moves };
    });
  }
}

const summaryOf = (delta: ImportDelta[], moves: ImportMoves) =>
  [delta.map(describeDelta).join(" "), describeMoves(moves)].filter(Boolean).join(" ");

/** Insert a parsed file's raw rows (and Green Button bills); used by import and rebuild. */
export function writeParsedRows(
  db: Db,
  fileId: number,
  parsed: ParsedUpload,
  sensorIds: ReadonlyMap<string, number>,
): number {
  const ins = db.$client.prepare(
    "INSERT INTO raw_rows (source_file_id, line_no, sensor_id, granularity, period_key, kwh, extra_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  for (const r of parsed.rows) {
    ins.run(
      fileId,
      r.line,
      sensorIds.get(r.sensorExternalId),
      parsed.granularity,
      r.periodKey,
      r.kwh,
      r.extra ? JSON.stringify(r.extra) : null,
    );
  }
  const meter =
    parsed.sensorKind === "meter"
      ? sensorIds.get(parsed.rows[0]?.sensorExternalId ?? "")
      : undefined;
  if (meter !== undefined && parsed.bills?.length) {
    const insBill = db.$client.prepare(
      `INSERT INTO actual_bills (source_file_id, sensor_id, period_start, period_end, days, bill_date, due_date, kwh,
         total_cad, amount_due_cad, equal_billing, components_json, lines_json, quality)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (source_file_id, sensor_id, period_start) DO NOTHING`,
    );
    for (const b of parsed.bills) {
      insBill.run(
        fileId,
        meter,
        b.periodStart,
        b.periodEnd,
        b.days,
        b.billDate,
        b.dueDate,
        b.kwh,
        b.components.totalCharges ?? null,
        b.components.amountDue ?? null,
        b.equalBilling ? 1 : 0,
        JSON.stringify(b.components),
        JSON.stringify(b.lines),
        b.quality,
      );
    }
  }
  return parsed.rows.length;
}
