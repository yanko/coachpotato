/**
 * Content hash of the data tables (ING-5, OPS-3 acceptance). Surrogate IDs and wall-clock
 * timestamps are left out; foreign keys are replaced by natural keys (file SHA-256, sensor
 * external ID). Bills are included. Users, sessions and the audit log are not data and are excluded; overrides,
 * settings and tariff prices are included (a restore must bring them back).
 */
import { createHash } from "node:crypto";
import type { Db } from "./db/index.ts";

const QUERIES: [string, string][] = [
  ["sensors", "SELECT external_id, kind, name, settings_json FROM sensors ORDER BY external_id"],
  [
    "source_files",
    `SELECT sha256, filename, kind, granularity, sensor_ids_json, range_start, range_end, row_count,
            stats_json, archive_path, import_order FROM source_files ORDER BY import_order`,
  ],
  [
    "raw_rows",
    `SELECT f.sha256, r.line_no, s.external_id, r.granularity, r.period_key, r.kwh, r.extra_json
       FROM raw_rows r JOIN source_files f ON f.id = r.source_file_id JOIN sensors s ON s.id = r.sensor_id
      ORDER BY f.sha256, r.line_no, s.external_id`,
  ],
  [
    "readings",
    `SELECT s.external_id, r.granularity, r.period_key, r.period_start_utc, r.kwh, r.source, f.sha256,
            r.quality, r.included, r.note, r.cost_cad, r.tou_code
       FROM readings r JOIN sensors s ON s.id = r.sensor_id JOIN source_files f ON f.id = r.source_file_id
      ORDER BY s.external_id, r.granularity, r.period_key`,
  ],
  [
    "import_conflicts",
    `SELECT s.external_id, c.granularity, c.period_key, c.kept_kwh, k.sha256, c.other_kwh, o.sha256, c.reason
       FROM import_conflicts c JOIN sensors s ON s.id = c.sensor_id
       JOIN source_files k ON k.id = c.kept_source_file_id JOIN source_files o ON o.id = c.other_source_file_id
      ORDER BY s.external_id, c.granularity, c.period_key, o.sha256`,
  ],
  [
    "quality_issues",
    `SELECT s.external_id, q.kind, q.start, q."end", q.hours, q.kwh_affected, q.excluded, q.detail
       FROM quality_issues q JOIN sensors s ON s.id = q.sensor_id
      ORDER BY s.external_id, q.kind, q.start`,
  ],
  [
    "reading_overrides",
    `SELECT s.external_id, o.range_start, o.range_end, o.op, o.value, o.reason, o.created_by,
            o.reverted_at IS NOT NULL
       FROM reading_overrides o JOIN sensors s ON s.id = o.sensor_id
      ORDER BY o.id`,
  ],
  [
    "actual_bills",
    `SELECT f.sha256, s.external_id, b.period_start, b.period_end, b.days, b.bill_date, b.due_date, b.kwh,
            b.total_cad, b.amount_due_cad, b.equal_billing, b.components_json, b.lines_json, b.quality
       FROM actual_bills b JOIN source_files f ON f.id = b.source_file_id JOIN sensors s ON s.id = b.sensor_id
      ORDER BY f.sha256, s.external_id, b.period_start`,
  ],
  ["settings", "SELECT key, value_json FROM settings ORDER BY key"],
  [
    "tariff_prices",
    `SELECT plan, effective_from, effective_to, prices_json, verified, source
       FROM tariff_prices ORDER BY plan, effective_from`,
  ],
];

export function dbContentHash(db: Db): string {
  const h = createHash("sha256");
  for (const [name, sql] of QUERIES) {
    h.update(`#${name}\n`);
    for (const row of db.$client.prepare(sql).raw().iterate()) h.update(`${JSON.stringify(row)}\n`);
  }
  return h.digest("hex");
}
