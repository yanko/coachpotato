/** Coach-house statement on a shared meter (SPEC §4.5). Read-only; settings change it. */
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { requireAdmin } from "../app.ts";
import { coachReport } from "../coach.ts";

const isoDate = z.iso.date();

export const coachRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook("preHandler", requireAdmin);
  app.get(
    "/api/coach",
    {
      schema: {
        querystring: z.object({
          sensor: z.coerce.number().int().positive().optional(),
          by: z.enum(["month", "bill"]).default("month"),
          from: isoDate.optional(),
          to: isoDate.optional(),
          estimate: z.enum(["true", "false"]).optional(),
        }),
      },
    },
    async (req) =>
      coachReport(db, {
        ...req.query,
        estimate: req.query.estimate === undefined ? undefined : req.query.estimate === "true",
      }),
  );
};
