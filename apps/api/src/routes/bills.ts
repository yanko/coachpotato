/**
 * Actual utility bills from Green Button UsageSummary entries (SPEC ING-3). The newest import
 * wins per (meter, bill period). Amounts are CAD as the utility stated them.
 */
import { type BillComponent, billEnergy, type EspiBillLine, impliedRates } from "@coachpotato/core";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { requireAdmin } from "../app.ts";
import type { Db } from "../db/index.ts";

interface BillRow {
  sensor_id: number;
  period_start: string;
  period_end: string;
  days: number;
  bill_date: string | null;
  due_date: string | null;
  kwh: number | null;
  total_cad: number | null;
  amount_due_cad: number | null;
  equal_billing: number;
  components_json: string;
  lines_json: string;
  quality: number | null;
  source_file_id: number;
  filename: string;
}

export function loadBills(db: Db, sensorId?: number) {
  const rows = db.$client
    .prepare<[number | null, number | null], BillRow>(
      `SELECT b.*, f.filename FROM actual_bills b JOIN source_files f ON f.id = b.source_file_id
        WHERE (? IS NULL OR b.sensor_id = ?)
          AND f.import_order = (SELECT max(f2.import_order) FROM actual_bills b2
                                  JOIN source_files f2 ON f2.id = b2.source_file_id
                                 WHERE b2.sensor_id = b.sensor_id AND b2.period_start = b.period_start)
        ORDER BY b.sensor_id, b.period_start`,
    )
    .all(sensorId ?? null, sensorId ?? null);
  return rows.map((r) => {
    const components = JSON.parse(r.components_json) as Partial<Record<BillComponent, number>>;
    const implied = impliedRates(components);
    return {
      sensorId: r.sensor_id,
      periodStart: r.period_start,
      periodEnd: r.period_end,
      days: r.days,
      billDate: r.bill_date,
      dueDate: r.due_date,
      kwh: r.kwh,
      totalCad: r.total_cad,
      amountDueCad: r.amount_due_cad,
      equalBilling: r.equal_billing === 1,
      energyCad: billEnergy(components),
      /** All-in cents per kWh (total charges / kWh). */
      allInCentsPerKwh:
        r.total_cad !== null && r.kwh ? Math.round((r.total_cad / r.kwh) * 10000) / 100 : null,
      components,
      implied,
      lines: JSON.parse(r.lines_json) as EspiBillLine[],
      quality: r.quality,
      sourceFileId: r.source_file_id,
      filename: r.filename,
    };
  });
}

export const billRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook("preHandler", requireAdmin);
  app.get(
    "/api/bills",
    {
      schema: { querystring: z.object({ sensor: z.coerce.number().int().positive().optional() }) },
    },
    async (req) => ({ bills: loadBills(db, req.query.sensor) }),
  );
};
