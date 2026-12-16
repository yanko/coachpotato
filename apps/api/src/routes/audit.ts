/** AUD-1: read, verify and export the audit log. There is deliberately no write route. */
import { Readable } from "node:stream";
import { desc, lt } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS } from "../app.ts";
import { auditCsv, verifyAudit } from "../audit.ts";
import { auditLog } from "../db/schema.ts";

export const auditRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  app.get(
    "/api/audit",
    {
      ...ACCESS.admin,
      schema: {
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(500).default(100),
          before: z.coerce.number().int().positive().optional(),
        }),
      },
    },
    async (req) => ({
      entries: db
        .select()
        .from(auditLog)
        .where(req.query.before ? lt(auditLog.id, req.query.before) : undefined)
        .orderBy(desc(auditLog.id))
        .limit(req.query.limit)
        .all(),
    }),
  );

  app.get("/api/audit/verify", { ...ACCESS.admin }, async () => verifyAudit(db));

  app.get("/api/audit/export.csv", { ...ACCESS.admin }, async (_req, reply) => {
    void reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", 'attachment; filename="coachpotato-audit.csv"');
    return reply.send(Readable.from(auditCsv(db)));
  });
};
