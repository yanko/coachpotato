/**
 * Derived data is a pure function of the immutable raw rows (ING-5, ING-6, OPS-3):
 * readings, import_conflicts and quality_issues for a sensor are wiped and recomputed from
 * raw_rows on every import or settings change. The same raw data therefore always gives the
 * same derived rows, whatever happened before.
 */
import {
  analyzeHourly,
  clockOf,
  deviceToInstant,
  ESPI_ESTIMATED,
  type Granularity,
  type RawHourRow,
  resolveDuplicate,
} from "@coachpotato/core";
import { SensorSettings } from "@coachpotato/schema";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/index.ts";
import { importConflicts, qualityIssues, readings, sensors } from "../db/schema.ts";
import type { FileKindKnown, RowExtra, SourceKind } from "./parse.ts";

/** Values closer than this are the same reading (the device writes 2 decimals). */
export const KWH_EPSILON = 0.0005;

export const SOURCE_OF_KIND: Record<FileKindKnown, SourceKind> = {
  efergy_csv: "efergy",
  xlsx: "xlsx",
  espi_xml: "hydro_one_meter",
};

export interface Candidate {
  sourceFileId: number;
  kind: FileKindKnown;
  rangeEnd: string;
  importOrder: number;
  /** The file's raw values for this key, in line order (more than one = in-file duplicate). */
  values: number[];
  resolved: number;
  /** Green Button extras of the first row (raw_rows.extra_json). */
  extra?: string | null;
}

/**
 * ING-6: prefer a non-dropout (non-zero) value, then the newer export (later data range end),
 * then the later import.
 */
export function pickWinner(cands: readonly Candidate[]): Candidate[] {
  return [...cands].sort((a, b) => {
    const za = a.resolved === 0 ? 1 : 0;
    const zb = b.resolved === 0 ? 1 : 0;
    if (za !== zb) return za - zb;
    if (a.rangeEnd !== b.rangeEnd) return a.rangeEnd < b.rangeEnd ? 1 : -1;
    return b.importOrder - a.importOrder;
  });
}

export function periodStartUtc(
  granularity: Granularity,
  periodKey: string,
  sensorKind: "ct" | "meter",
  settings: SensorSettings,
): string {
  if (sensorKind === "meter") return new Date(periodKey).toISOString();
  const text =
    granularity === "hour"
      ? periodKey
      : granularity === "day"
        ? `${periodKey} 00:00`
        : `${periodKey}-01 00:00`;
  return new Date(deviceToInstant(text, clockOf(settings)).epochMilliseconds).toISOString();
}

interface RawJoined {
  period_key: string;
  kwh: number;
  extra_json: string | null;
  source_file_id: number;
  kind: FileKindKnown;
  range_end: string;
  import_order: number;
}

export function sensorSettings(json: string): SensorSettings {
  return SensorSettings.parse(JSON.parse(json));
}

/** Recompute readings, conflicts and (hourly CT) quality for one sensor and granularity. */
export function deriveSensor(db: Db, sensorId: number, granularity: Granularity): void {
  const sensor = db.select().from(sensors).where(eq(sensors.id, sensorId)).get();
  if (!sensor) throw new Error(`Unknown sensor ${sensorId}`);
  const settings = sensorSettings(sensor.settingsJson);

  const raw = db.$client
    .prepare<[number, string], RawJoined>(
      `SELECT r.period_key, r.kwh, r.extra_json, r.source_file_id, f.kind, f.range_end, f.import_order
         FROM raw_rows r JOIN source_files f ON f.id = r.source_file_id
        WHERE r.sensor_id = ? AND r.granularity = ?
        ORDER BY r.period_key, f.import_order, r.line_no`,
    )
    .all(sensorId, granularity);

  const byKey = new Map<string, Map<number, Candidate>>();
  for (const r of raw) {
    let files = byKey.get(r.period_key);
    if (!files) {
      files = new Map();
      byKey.set(r.period_key, files);
    }
    const c = files.get(r.source_file_id);
    if (c) c.values.push(r.kwh);
    else
      files.set(r.source_file_id, {
        sourceFileId: r.source_file_id,
        kind: r.kind,
        rangeEnd: r.range_end,
        importOrder: r.import_order,
        values: [r.kwh],
        resolved: 0,
        extra: r.extra_json,
      });
  }

  const insReading = db.$client.prepare(
    `INSERT INTO readings (sensor_id, granularity, period_key, period_start_utc, kwh, source, source_file_id,
       quality, included, note, cost_cad, tou_code)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insConflict = db.$client.prepare(
    `INSERT INTO import_conflicts (sensor_id, granularity, period_key, kept_kwh, kept_source_file_id, other_kwh, other_source_file_id, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const hourInput: RawHourRow[] = [];
  db.transaction(() => {
    db.delete(readings)
      .where(and(eq(readings.sensorId, sensorId), eq(readings.granularity, granularity)))
      .run();
    db.delete(importConflicts)
      .where(
        and(eq(importConflicts.sensorId, sensorId), eq(importConflicts.granularity, granularity)),
      )
      .run();

    for (const [key, files] of byKey) {
      const cands = [...files.values()];
      for (const c of cands) c.resolved = resolveDuplicate(c.values);
      const [win, ...others] = pickWinner(cands);
      if (!win) continue;
      const x = win.extra ? (JSON.parse(win.extra) as RowExtra) : null;
      // Utility-estimated meter hours are counted but flagged (likely outages or comms gaps).
      const estimated = x?.q != null && ESPI_ESTIMATED.has(x.q);
      insReading.run(
        sensorId,
        granularity,
        key,
        periodStartUtc(granularity, key, sensor.kind, settings),
        win.resolved,
        SOURCE_OF_KIND[win.kind],
        win.sourceFileId,
        estimated ? "estimated" : null,
        estimated ? 1 : null,
        estimated ? "Estimated by the utility" : null,
        x?.c ?? null,
        x?.t ?? null,
      );
      for (const o of others) {
        if (Math.abs(o.resolved - win.resolved) <= KWH_EPSILON) continue;
        const reason = win.resolved !== 0 && o.resolved === 0 ? "non_dropout" : "newer_export";
        insConflict.run(
          sensorId,
          granularity,
          key,
          win.resolved,
          win.sourceFileId,
          o.resolved,
          o.sourceFileId,
          reason,
        );
      }
      // DQ sees the winning file's raw values, in-file duplicates included.
      if (granularity === "hour" && sensor.kind === "ct") {
        for (const v of win.values) hourInput.push({ deviceText: key, kwh: v });
      }
    }

    if (granularity === "hour" && sensor.kind === "ct")
      applyQuality(db, sensorId, settings, hourInput);
  });
}

function applyQuality(
  db: Db,
  sensorId: number,
  settings: SensorSettings,
  rows: RawHourRow[],
): void {
  db.delete(qualityIssues).where(eq(qualityIssues.sensorId, sensorId)).run();
  if (rows.length === 0) return;
  const dq = analyzeHourly(rows, settings);
  const upd = db.$client.prepare(
    `UPDATE readings SET quality = ?, included = ?, note = ?
      WHERE sensor_id = ? AND granularity = 'hour' AND period_key = ?`,
  );
  for (const h of dq.hours) {
    if (h.kwh === null) continue; // gaps have no reading row
    upd.run(h.cls, h.included ? 1 : 0, h.note ?? null, sensorId, h.deviceText);
  }
  const ins = db.$client.prepare(
    `INSERT INTO quality_issues (sensor_id, kind, start, end, hours, kwh_affected, excluded, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const i of dq.issues) {
    ins.run(
      sensorId,
      i.kind,
      i.start,
      i.end,
      i.hours,
      i.kwhAffected,
      i.excluded ? 1 : 0,
      i.detail ?? null,
    );
  }
}
