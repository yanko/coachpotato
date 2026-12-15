/**
 * The utility meter against the clamp: clock-offset detection with an audited one-click apply,
 * and the utility's estimated hours (likely outages) next to what the clamp saw.
 */
import {
  type Clock,
  clockLabel,
  clockOf,
  instantToDeviceText,
  offsetDetection,
  sameClock,
} from "@coachpotato/core";
import { ClockMode, SensorSettings } from "@coachpotato/schema";
import { eq } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { audit, requireAdmin } from "../app.ts";
import { readings, sensors } from "../db/schema.ts";
import { deriveSensor, sensorSettings } from "../ingest/derive.ts";
import { loadCleaned, loadMeterHours, meterSensor, pickSensor, SensorQuery } from "../load.ts";

/** r improvement over the current clock needed before a change is suggested. */
const SUGGEST_MARGIN = 0.01;

export const meterRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook("preHandler", requireAdmin);

  app.get(
    "/api/analytics/meter-check",
    { schema: { querystring: SensorQuery } },
    async (req, reply) => {
      const clamp = pickSensor(db, req.query.sensor);
      if (clamp?.kind !== "ct") return reply.code(404).send({ error: "No clamp sensor" });
      const meter = meterSensor(db);
      const settings = sensorSettings(clamp.settingsJson);
      const current = clockOf(settings);
      if (!meter) return { meter: null, current: { clock: current, label: clockLabel(current) } };
      const cleaned = loadCleaned(db, clamp.id);
      const meterHours = loadMeterHours(db, meter.id);
      const detection = offsetDetection(cleaned, meterHours);
      const byText = new Map(cleaned.map((h) => [h.deviceText, h]));
      const estimated = meterHours
        .filter((h) => h.quality === "estimated")
        .map((h) => {
          const local = instantToDeviceText(h.startUtc, "local_with_dst");
          const clampHour = byText.get(instantToDeviceText(h.startUtc, current));
          return {
            startUtc: h.startUtc,
            local,
            kwh: h.kwh,
            clamp: clampHour ? { cls: clampHour.cls, kwh: clampHour.kwh } : null,
          };
        });
      const sameAsCurrent = (c: Clock) => sameClock(c, current);
      const currentR = detection.candidates.find((c) => sameAsCurrent(c.clock))?.r ?? null;
      const best = detection.best;
      // Suggest only a clear improvement over the current clock.
      const suggestion =
        best &&
        !sameAsCurrent(best.clock) &&
        (currentR === null || (best.r ?? 0) - currentR >= SUGGEST_MARGIN)
          ? best
          : null;
      return {
        meter: { id: meter.id, name: meter.name, hours: meterHours.length },
        current: {
          clock: current,
          label: clockLabel(current),
          r: currentR,
        },
        detection,
        suggestion,
        estimated: {
          hours: estimated.length,
          clampMissing: estimated.filter((e) => e.clamp?.cls !== "ok").length,
          dates: [...new Set(estimated.map((e) => e.local.slice(0, 10)))],
          rows: estimated,
        },
      };
    },
  );

  app.post(
    "/api/sensors/:id/clock",
    {
      schema: {
        params: z.object({ id: z.coerce.number().int().positive() }),
        body: z.object({
          clockMode: ClockMode,
          clockOffsetMinutes: z.int().min(-720).max(840).nullable().default(null),
          /** Correlation that motivated the change (offset detection), for the audit trail. */
          r: z.number().min(-1).max(1).nullable().default(null),
        }),
      },
    },
    async (req, reply) => {
      const before = db.select().from(sensors).where(eq(sensors.id, req.params.id)).get();
      if (!before) return reply.code(404).send({ error: "No such sensor" });
      const { clockMode, clockOffsetMinutes, r } = req.body;
      if (clockMode === "fixed_offset" && clockOffsetMinutes === null)
        return reply.code(400).send({ error: "A fixed-offset clock needs clockOffsetMinutes" });
      const prev = sensorSettings(before.settingsJson);
      const next = SensorSettings.parse({
        ...prev,
        clockMode,
        clockOffsetMinutes: clockMode === "fixed_offset" ? clockOffsetMinutes : null,
      });
      db.transaction(() => {
        db.update(sensors)
          .set({ settingsJson: JSON.stringify(next) })
          .where(eq(sensors.id, before.id))
          .run();
        const grans = db
          .selectDistinct({ g: readings.granularity })
          .from(readings)
          .where(eq(readings.sensorId, before.id))
          .all();
        for (const { g } of grans) deriveSensor(db, before.id, g);
        audit(req, reply, {
          action: "sensor.clock.apply",
          entityType: "sensor",
          entityId: before.id,
          before: {
            clock: clockLabel(clockOf(prev)),
            clockMode: prev.clockMode,
            clockOffsetMinutes: prev.clockOffsetMinutes,
          },
          after: {
            clock: clockLabel(clockOf(next)),
            clockMode,
            clockOffsetMinutes: next.clockOffsetMinutes,
            r,
          },
        });
      });
      return { clock: clockOf(next), label: clockLabel(clockOf(next)) };
    },
  );
};
