/** Excel export (SPEC ING-9): a date range and layer as an .xlsx built by @coachpotato/core. */
import { exportTables, writeWorkbook } from "@coachpotato/core";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { requireAdmin } from "../app.ts";
import { coachReport } from "../coach.ts";
import {
  costOptions,
  HourText,
  LayerQuery,
  loadIssues,
  loadLayer,
  overrideRows,
  pickSensor,
  SensorQuery,
  toOverride,
} from "../load.ts";
import { APP_VERSION } from "../version.ts";

export const exportRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook("preHandler", requireAdmin);

  app.get(
    "/api/export/xlsx",
    {
      schema: {
        querystring: SensorQuery.extend(LayerQuery.shape).extend({
          from: HourText.optional(),
          to: HourText.optional(),
          basis: z.enum(["measured", "cleaned"]).default("measured"),
          prices: z.enum(["current", "historical"]).default("current"),
        }),
      },
    },
    async (req, reply) => {
      const s = pickSensor(db, req.query.sensor);
      if (!s) return reply.code(404).send({ error: "No data to export yet" });
      const { hours } = loadLayer(db, s, req.query.layer);
      if (!hours.length) return reply.code(404).send({ error: "No hourly data to export yet" });
      const from = req.query.from ?? (hours[0]?.deviceText as string);
      const to = req.query.to ?? (hours.at(-1)?.deviceText as string);
      if (from > to) return reply.code(422).send({ error: "The range ends before it starts" });
      const { threshold, ...opts } = costOptions(db, s, hours, req.query);
      const tables = exportTables({
        sensorName: s.name,
        layer: req.query.layer,
        from,
        to,
        hours,
        costOptions: opts,
        threshold,
        issues: loadIssues(db, s.id),
        overrides: overrideRows(db, s.id, true).map((r) => ({
          ...toOverride(r),
          reason: r.reason,
          createdBy: r.createdBy,
          createdAt: r.createdAt,
        })),
        generatedAt: new Date().toISOString(),
        appVersion: APP_VERSION,
      });
      const coach = coachReport(db, { from: from.slice(0, 10), to: to.slice(0, 10) });
      if (coach.available && coach.statement) {
        const r = coach.rates;
        tables.coach = {
          ...coach.statement,
          note: `Coach house = clamp (${coach.clamp.name}) on the shared meter (${coach.meter.name}). Energy at the utility's own hourly price; delivery ${r?.deliveryCentsPerKwh.toFixed(2)} ¢/kWh and regulatory ${r?.regulatoryCentsPerKwh.toFixed(2)} ¢/kWh (${coach.ratesSource === "settings" ? "from Settings" : "derived from the bills"}); OER and HST from Settings, effective-dated. Fixed charge: ${coach.fixedCharge.mode}. Gap estimation ${coach.estimate ? "on" : "off"}; rows under 90 % clamp coverage are marked estimated.`,
        };
      }
      const bytes = await writeWorkbook(tables);
      const name = `coachpotato-${from.slice(0, 10)}-to-${to.slice(0, 10)}-${req.query.layer}.xlsx`;
      return reply
        .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        .header("content-disposition", `attachment; filename="${name}"`)
        .send(Buffer.from(bytes));
    },
  );
};
