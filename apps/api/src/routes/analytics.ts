/**
 * Analytics for the web pages. All aggregation is done by @coachpotato/core; these routes only load
 * the stored readings and call it.
 */
import {
  dailySeries,
  hourDayMatrix,
  hourlySeries,
  issueGroups,
  overview,
  planComparison,
} from "@coachpotato/core";
import { and, count, desc, eq } from "drizzle-orm";
import type { FastifyReply } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS } from "../app.ts";
import { importConflicts, readings, sourceFiles } from "../db/schema.ts";
import {
  costOptions,
  HourText,
  LayerQuery,
  loadCleaned,
  loadIssues,
  loadLayer,
  meterSensor,
  pickSensor,
  type Sensor,
  SensorQuery,
  sensorView,
} from "../load.ts";

const Query = SensorQuery.extend(LayerQuery.shape);

export const analyticsRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  /** Resolve the sensor or reply with an empty-state body. */
  function withSensor(id: number | undefined, reply: FastifyReply): Sensor | null {
    const s = pickSensor(db, id);
    if (!s) {
      void reply.code(id ? 404 : 200).send(id ? { error: "No such sensor" } : { sensor: null });
      return null;
    }
    return s;
  }

  app.get(
    "/api/analytics/overview",
    { ...ACCESS.viewer, schema: { querystring: Query } },
    async (req, reply) => {
      const s = withSensor(req.query.sensor, reply);
      if (!s) return reply;
      const { cleaned, hours } = loadLayer(db, s, req.query.layer);
      const issues = loadIssues(db, s.id);
      const lastImport = db
        .select({ at: sourceFiles.importedAt, filename: sourceFiles.filename })
        .from(sourceFiles)
        .orderBy(desc(sourceFiles.importOrder))
        .get();
      // ING-10 "Data through": the last stored hour per source (by instant, not file ranges,
      // whose clamp and meter keys don't sort together).
      const lastHour = (sensorId: number) =>
        db
          .select({ key: readings.periodKey, startUtc: readings.periodStartUtc })
          .from(readings)
          .where(and(eq(readings.sensorId, sensorId), eq(readings.granularity, "hour")))
          .orderBy(desc(readings.periodStartUtc))
          .get() ?? null;
      const clampLast = s.kind === "ct" ? lastHour(s.id) : null;
      const anyMeter = meterSensor(db);
      // KPIs follow the layer; the health score is always about the data itself (cleaned).
      const o = { ...overview(hours, issues), health: overview(cleaned, issues).health };
      // EFC-10: the price plan applies to the whole account, so with meter data the plan advice
      // comes from the meter. Without it, a sub-unit clamp's own comparison is the fallback,
      // labelled as the coach house only.
      const subUnit = s.kind === "ct" && sensorView(s).settings.role === "sub_unit";
      const meter = subUnit ? meterSensor(db) : undefined;
      const meterHours = meter ? loadLayer(db, meter, req.query.layer).hours : [];
      const account =
        meter && meterHours.length
          ? planComparison(meterHours, costOptions(db, meter, meterHours))
          : null;
      const costs =
        account || !hours.length ? null : planComparison(hours, costOptions(db, s, hours));
      const brief = (c: NonNullable<typeof account>, sensorId: number) => ({
        sensorId,
        pricesAsOf: c.pricesAsOf,
        all: c.all,
        complete: c.complete,
        cheapest: c.cheapest,
        unpricedKwh: c.unpricedKwh,
        months: c.months.map((m) => ({
          month: m.month,
          kwh: m.kwh,
          coverage: m.coverage,
          incomplete: m.incomplete,
        })),
      });
      return {
        sensor: sensorView(s),
        layer: req.query.layer,
        overview: o,
        issueGroups: issueGroups(issues),
        conflicts:
          db
            .select({ n: count() })
            .from(importConflicts)
            .where(eq(importConflicts.sensorId, s.id))
            .get()?.n ?? 0,
        lastImport: lastImport ?? null,
        lastHourlyReading: (clampLast ?? lastHour(s.id))?.key ?? null,
        dataThrough: {
          clamp: clampLast && { sensor: s.name, ...clampLast },
          meter: anyMeter ? { sensor: anyMeter.name, ...(lastHour(anyMeter.id) ?? {}) } : null,
          lastImport: lastImport ?? null,
        },
        costs:
          account && meter
            ? { source: "account" as const, subUnit, ...brief(account, meter.id) }
            : costs && { source: "sensor" as const, subUnit, ...brief(costs, s.id) },
      };
    },
  );

  app.get(
    "/api/analytics/hourly",
    {
      ...ACCESS.viewer,
      schema: {
        querystring: Query.extend({ from: HourText.optional(), to: HourText.optional() }),
      },
    },
    async (req, reply) => {
      const s = withSensor(req.query.sensor, reply);
      if (!s) return reply;
      const { hours } = loadLayer(db, s, req.query.layer);
      const last = hours.at(-1)?.deviceText;
      // Default: the last 14 days of data.
      const to = req.query.to ?? last;
      const from =
        req.query.from ??
        (last ? hours[Math.max(0, hours.length - 14 * 24)]?.deviceText : undefined);
      return {
        sensor: sensorView(s),
        layer: req.query.layer,
        from,
        to,
        range: last ? { first: hours[0]?.deviceText, last } : null,
        ...hourlySeries(hours, { from, to }),
      };
    },
  );

  app.get(
    "/api/analytics/daily",
    { ...ACCESS.viewer, schema: { querystring: Query } },
    async (req, reply) => {
      const s = withSensor(req.query.sensor, reply);
      if (!s) return reply;
      const { hours } = loadLayer(db, s, req.query.layer);
      return { sensor: sensorView(s), layer: req.query.layer, days: dailySeries(hours) };
    },
  );

  app.get(
    "/api/analytics/heatmap",
    { ...ACCESS.viewer, schema: { querystring: Query } },
    async (req, reply) => {
      const s = withSensor(req.query.sensor, reply);
      if (!s) return reply;
      const { hours } = loadLayer(db, s, req.query.layer);
      return { sensor: sensorView(s), layer: req.query.layer, ...hourDayMatrix(hours) };
    },
  );

  app.get(
    "/api/analytics/costs",
    {
      ...ACCESS.viewer,
      schema: {
        querystring: Query.extend({
          basis: z.enum(["measured", "cleaned"]).default("measured"),
          prices: z.enum(["current", "historical"]).default("current"),
        }),
      },
    },
    async (req, reply) => {
      const s = withSensor(req.query.sensor, reply);
      if (!s) return reply;
      const { hours } = loadLayer(db, s, req.query.layer);
      return {
        sensor: sensorView(s),
        layer: req.query.layer,
        prices: req.query.prices,
        comparison: hours.length
          ? planComparison(
              hours,
              costOptions(db, s, hours, { basis: req.query.basis, prices: req.query.prices }),
            )
          : null,
      };
    },
  );

  app.get(
    "/api/quality/summary",
    { ...ACCESS.viewer, schema: { querystring: SensorQuery } },
    async (req, reply) => {
      const s = withSensor(req.query.sensor, reply);
      if (!s) return reply;
      // Data quality is about the data as imported and cleaned, whatever layer is chosen.
      const hours = loadCleaned(db, s.id);
      const issues = loadIssues(db, s.id);
      return {
        sensor: sensorView(s),
        overview: overview(hours, issues),
        groups: issueGroups(issues),
        issues,
        days: dailySeries(hours).map((d) => ({
          date: d.date,
          coverage: d.coverage,
          kwh: d.kwh,
          gapHours: d.gapHours,
          dropoutHours: d.dropoutHours,
          excludedHours: d.excludedHours,
        })),
      };
    },
  );
};
