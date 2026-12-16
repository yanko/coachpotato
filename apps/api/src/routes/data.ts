/** Sensors, conflicts and data-quality issues (read), sensor settings (write). */
import { SensorSettings } from "@coachpotato/schema";
import { and, asc, count, eq, type SQL } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS, audit } from "../app.ts";
import { importConflicts, qualityIssues, readings, sensors } from "../db/schema.ts";
import { deriveSensor, sensorSettings } from "../ingest/derive.ts";

const Page = z.object({
  sensor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

export const dataRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  const sensorView = (s: typeof sensors.$inferSelect) => {
    const { settingsJson, ...rest } = s;
    return { ...rest, settings: sensorSettings(settingsJson) };
  };

  app.get("/api/sensors", { ...ACCESS.viewer }, async () => ({
    sensors: db.select().from(sensors).orderBy(asc(sensors.id)).all().map(sensorView),
  }));

  app.patch(
    "/api/sensors/:id",
    {
      ...ACCESS.editor,
      schema: {
        params: z.object({ id: z.coerce.number().int().positive() }),
        body: z.object({
          name: z.string().trim().min(1).max(100).optional(),
          settings: SensorSettings.partial().optional(),
        }),
      },
    },
    async (req, reply) => {
      const before = db.select().from(sensors).where(eq(sensors.id, req.params.id)).get();
      if (!before) return reply.code(404).send({ error: "No such sensor" });
      const settings = SensorSettings.parse({
        ...sensorSettings(before.settingsJson),
        ...req.body.settings,
      });
      if (settings.clockMode === "fixed_offset" && settings.clockOffsetMinutes === null)
        return reply.code(400).send({ error: "A fixed-offset clock needs clockOffsetMinutes" });
      const after = db.transaction(() => {
        const row = db
          .update(sensors)
          .set({ name: req.body.name ?? before.name, settingsJson: JSON.stringify(settings) })
          .where(eq(sensors.id, before.id))
          .returning()
          .get();
        // Clock mode and DQ settings change derived data: recompute it from raw.
        const grans = db
          .selectDistinct({ g: readings.granularity })
          .from(readings)
          .where(eq(readings.sensorId, before.id))
          .all();
        for (const { g } of grans) deriveSensor(db, before.id, g);
        audit(req, reply, {
          action: "sensor.update",
          entityType: "sensor",
          entityId: before.id,
          before: sensorView(before),
          after: sensorView(row),
        });
        return row;
      });
      return { sensor: sensorView(after) };
    },
  );

  app.get("/api/conflicts", { ...ACCESS.viewer, schema: { querystring: Page } }, async (req) => {
    const where: SQL | undefined = req.query.sensor
      ? eq(importConflicts.sensorId, req.query.sensor)
      : undefined;
    return {
      total: db.select({ n: count() }).from(importConflicts).where(where).get()?.n ?? 0,
      conflicts: db
        .select()
        .from(importConflicts)
        .where(where)
        .orderBy(
          asc(importConflicts.sensorId),
          asc(importConflicts.granularity),
          asc(importConflicts.periodKey),
        )
        .limit(req.query.limit)
        .offset(req.query.offset)
        .all(),
    };
  });

  app.get(
    "/api/quality/issues",
    {
      ...ACCESS.viewer,
      schema: { querystring: Page.extend({ kind: z.string().max(32).optional() }) },
    },
    async (req) => {
      const conds: SQL[] = [];
      if (req.query.sensor) conds.push(eq(qualityIssues.sensorId, req.query.sensor));
      if (req.query.kind) conds.push(eq(qualityIssues.kind, req.query.kind));
      const where = conds.length ? and(...conds) : undefined;
      return {
        total: db.select({ n: count() }).from(qualityIssues).where(where).get()?.n ?? 0,
        issues: db
          .select()
          .from(qualityIssues)
          .where(where)
          .orderBy(asc(qualityIssues.start))
          .limit(req.query.limit)
          .offset(req.query.offset)
          .all(),
      };
    },
  );
};
