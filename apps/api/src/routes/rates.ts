/**
 * Rate sources and "Check for rate updates" (SPEC §4.15). Admin only. The only routes that make
 * outbound requests: `…/test` and `/api/rates/check`, each on an admin's click.
 */

import { planRateChanges } from "@coachpotato/core";
import { RateSourceEdit } from "@coachpotato/schema";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS, audit, auditContext } from "../app.ts";
import {
  applyRates,
  checkRates,
  createSource,
  deleteSource,
  listSources,
  RateError,
  runSource,
  saveTemplate,
  sourceView,
  storedTables,
  updateSource,
  validTemplate,
} from "../rates/index.ts";

const idParam = z.object({ id: z.coerce.number().int().positive() });

export const rateRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  /** Runs `fn`; a RateError becomes its status, an audited `rates.reject` and `{ error }`. */
  async function guarded<T>(req: FastifyRequest, reply: FastifyReply, fn: () => T | Promise<T>) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof RateError)) throw e;
      reply.code(e.status);
      audit(req, reply, {
        action: "rates.reject",
        entityType: "rate_sources",
        after: { error: e.message },
      });
      return { error: e.message };
    }
  }

  app.get("/api/rates/sources", { ...ACCESS.admin }, async () => ({
    sources: listSources(db),
    tables: (({ rpp, delivery }) => ({ rpp, delivery }))(storedTables(db)),
  }));

  app.post(
    "/api/rates/sources",
    { ...ACCESS.admin, schema: { body: RateSourceEdit.extend({ template: z.unknown() }) } },
    async (req, reply) =>
      guarded(req, reply, () => {
        const { template, ...e } = req.body;
        reply.code(201);
        return createSource(db, e, template, auditContext(req));
      }),
  );

  app.put(
    "/api/rates/sources/:id",
    { ...ACCESS.admin, schema: { params: idParam, body: RateSourceEdit } },
    async (req, reply) =>
      guarded(req, reply, () => updateSource(db, req.params.id, req.body, auditContext(req))),
  );

  app.delete(
    "/api/rates/sources/:id",
    { ...ACCESS.admin, schema: { params: idParam } },
    async (req, reply) =>
      guarded(req, reply, () => {
        deleteSource(db, req.params.id, auditContext(req));
        return { ok: true };
      }),
  );

  app.post(
    "/api/rates/sources/:id/template",
    {
      ...ACCESS.admin,
      schema: {
        params: idParam,
        body: z.object({
          template: z.unknown(),
          note: z.string().trim().max(200).nullable().optional(),
        }),
      },
    },
    async (req, reply) =>
      guarded(req, reply, () =>
        saveTemplate(
          db,
          req.params.id,
          req.body.template,
          req.body.note || null,
          auditContext(req),
        ),
      ),
  );

  /**
   * Test (RS-3): a dry run of `template` (saved or not) against the source's stored URL. Shows
   * the parsed rows, every validation result and what a check would change. Saves nothing.
   */
  app.post(
    "/api/rates/sources/:id/test",
    { ...ACCESS.admin, schema: { params: idParam, body: z.object({ template: z.unknown() }) } },
    async (req, reply) =>
      guarded(req, reply, async () => {
        const src = sourceView(db, req.params.id);
        const template = validTemplate(req.body.template);
        const run = await runSource(src, template, app.rateFetch);
        const tables = storedTables(db);
        const changes = run.ok
          ? planRateChanges(
              [
                {
                  rows: run.rows,
                  effectiveTo: template.effectiveTo,
                  meta: {
                    name: src.name,
                    url: src.url,
                    checkedOn: new Date().toISOString().slice(0, 10),
                  },
                },
              ],
              tables.rpp,
              tables.delivery,
            ).changes
          : [];
        audit(req, reply, {
          action: "rates.test",
          entityType: "rate_sources",
          entityId: src.id,
          after: { name: src.name, url: src.url, ok: run.ok, error: run.error },
        });
        return { ...run, changes };
      }),
  );

  /** Check for rate updates (RS-4): fetch every enabled source and diff. Saves nothing. */
  app.post("/api/rates/check", { ...ACCESS.admin }, async (req, reply) =>
    guarded(req, reply, () => {
      const ctx = auditContext(req);
      return checkRates(db, app.rateFetch, ctx);
    }),
  );

  /** Applies the approved sources of a check (RS-4). */
  app.post(
    "/api/rates/apply",
    {
      ...ACCESS.admin,
      schema: {
        body: z.object({
          checkId: z.string().uuid(),
          sourceIds: z.array(z.int().positive()).max(50),
        }),
      },
    },
    async (req, reply) =>
      guarded(req, reply, () =>
        applyRates(db, req.body.checkId, req.body.sourceIds, auditContext(req)),
      ),
  );
};
