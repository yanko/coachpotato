/**
 * Reading overrides and "What changed?" (SPEC §4.9). Overrides are separate rows, applied on
 * read in the adjusted layer; revert sets `reverted_at` (rows are never deleted).
 */
import { applyOverrides, layerChanges, overrideProblem } from "@coachpotato/core";
import { NewOverride } from "@coachpotato/schema";
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS, audit } from "../app.ts";
import { readingOverrides } from "../db/schema.ts";
import { sensorSettings } from "../ingest/derive.ts";
import {
  loadCleaned,
  type OverrideRow,
  overrideRows,
  pickSensor,
  SensorQuery,
  sensorView,
  toOverride,
} from "../load.ts";

const view = (r: OverrideRow) => ({
  id: r.id,
  sensorId: r.sensorId,
  from: r.rangeStart,
  to: r.rangeEnd,
  op: r.op,
  value: r.value,
  reason: r.reason,
  createdBy: r.createdBy,
  createdAt: r.createdAt,
  revertedAt: r.revertedAt,
  revertedBy: r.revertedBy,
});

export const adjustRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  /** Every override (active and reverted) with what each active one does now. */
  app.get(
    "/api/overrides",
    { ...ACCESS.viewer, schema: { querystring: SensorQuery } },
    async (req, reply) => {
      const s = pickSensor(db, req.query.sensor);
      if (!s) return reply.code(req.query.sensor ? 404 : 200).send({ sensor: null, overrides: [] });
      const rows = overrideRows(db, s.id);
      const active = rows.filter((r) => !r.revertedAt);
      const { effects } = applyOverrides(loadCleaned(db, s.id), active.map(toOverride));
      const byId = new Map(effects.map((e) => [e.id, e]));
      return {
        sensor: sensorView(s),
        overrides: rows.reverse().map((r) => ({ ...view(r), effect: byId.get(r.id) ?? null })),
      };
    },
  );

  app.post(
    "/api/overrides",
    { ...ACCESS.editor, schema: { body: NewOverride } },
    async (req, reply) => {
      const s = pickSensor(db, req.body.sensorId);
      const b = req.body;
      const problem = !s
        ? "No such sensor"
        : overrideProblem({ from: b.from, to: b.to, op: b.op, value: b.value });
      if (problem || !s) {
        reply.code(s ? 422 : 404);
        audit(req, reply, {
          action: "override.reject",
          entityType: "reading_override",
          after: { ...b, problem },
        });
        return { error: problem };
      }
      const row = db
        .insert(readingOverrides)
        .values({
          sensorId: s.id,
          rangeStart: b.from,
          rangeEnd: b.to,
          op: b.op,
          value: b.value,
          reason: b.reason,
          createdBy: req.user?.username ?? "admin",
          createdAt: new Date().toISOString(),
        })
        .returning()
        .get();
      const active = overrideRows(db, s.id, true).map(toOverride);
      const effect =
        applyOverrides(loadCleaned(db, s.id), active).effects.find((e) => e.id === row.id) ?? null;
      reply.code(201);
      audit(req, reply, {
        action: "override.create",
        entityType: "reading_override",
        entityId: row.id,
        after: { ...view(row), effect },
      });
      return { ...view(row), effect };
    },
  );

  app.post(
    "/api/overrides/:id/revert",
    { ...ACCESS.editor, schema: { params: z.object({ id: z.coerce.number().int().positive() }) } },
    async (req, reply) => {
      const before = db
        .select()
        .from(readingOverrides)
        .where(and(eq(readingOverrides.id, req.params.id), isNull(readingOverrides.revertedAt)))
        .get();
      if (!before) {
        reply.code(404);
        audit(req, reply, {
          action: "override.reject",
          entityType: "reading_override",
          entityId: req.params.id,
        });
        return { error: "No active override with that id" };
      }
      const after = db
        .update(readingOverrides)
        .set({ revertedAt: new Date().toISOString(), revertedBy: req.user?.username ?? "admin" })
        .where(eq(readingOverrides.id, before.id))
        .returning()
        .get();
      audit(req, reply, {
        action: "override.revert",
        entityType: "reading_override",
        entityId: before.id,
        before: view(before),
        after: view(after),
      });
      return view(after);
    },
  );

  /** "What changed?": totals per layer and month, and each active override's effect. */
  app.get(
    "/api/analytics/changes",
    { ...ACCESS.viewer, schema: { querystring: SensorQuery } },
    async (req, reply) => {
      const s = pickSensor(db, req.query.sensor);
      if (!s) return reply.code(req.query.sensor ? 404 : 200).send({ sensor: null });
      const changes = layerChanges(loadCleaned(db, s.id), {
        overrides: overrideRows(db, s.id, true).map(toOverride),
        calibrationFactor: sensorSettings(s.settingsJson).calibrationFactor,
      });
      return { sensor: sensorView(s), ...changes };
    },
  );
};
