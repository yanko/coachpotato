/** AUD-1: read, verify and export the audit log. There is deliberately no write route. */
import { Readable } from "node:stream";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS } from "../app.ts";
import { auditCsv, verifyAudit } from "../audit.ts";
import { AUDIT_CATEGORIES, auditActors, queryAudit } from "../audit-view.ts";

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Start of a Toronto calendar day as a UTC instant (the audit log stores UTC). */
const torontoDayStart = (day: string) =>
  Temporal.PlainDate.from(day).toZonedDateTime("America/Toronto").toInstant().toString();

export const auditRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  // AUD-2: filters (user, category, outcome, Toronto date range, text), newest first, keyset
  // pagination by id. Each row carries its category, outcome and a plain-English sentence.
  app.get(
    "/api/audit",
    {
      ...ACCESS.admin,
      schema: {
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(500).default(100),
          before: z.coerce.number().int().positive().optional(),
          user: z.string().max(64).optional(),
          category: z.enum(AUDIT_CATEGORIES).optional(),
          outcome: z.enum(["success", "refused"]).optional(),
          from: isoDay.optional(),
          to: isoDay.optional(),
          q: z.string().trim().max(200).optional(),
        }),
      },
    },
    async (req) => {
      const { from, to, ...f } = req.query;
      const page = queryAudit(db, {
        ...f,
        q: f.q || undefined,
        fromTs: from ? torontoDayStart(from) : undefined,
        toTs: to
          ? torontoDayStart(Temporal.PlainDate.from(to).add({ days: 1 }).toString())
          : undefined,
      });
      // The user filter's choices come with the first page only.
      return req.query.before ? page : { ...page, actors: auditActors(db) };
    },
  );

  app.get("/api/audit/verify", { ...ACCESS.admin }, async () => verifyAudit(db));

  app.get("/api/audit/export.csv", { ...ACCESS.admin }, async (_req, reply) => {
    void reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", 'attachment; filename="coachpotato-audit.csv"');
    return reply.send(Readable.from(auditCsv(db)));
  });
};
