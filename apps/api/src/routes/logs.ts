/**
 * LOG-1..3: browser log ingest (public, rate-limited) and the admin's Logs page API: filtered
 * reads, a live SSE stream, NDJSON export, and everything recorded for one request ID.
 */
import {
  ClientLogBatch,
  LOG_CATEGORIES,
  LOG_LEVELS,
  LOG_SOURCES,
  type LogCategory,
} from "@coachpotato/schema";
import { asc, eq } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS } from "../app.ts";
import { auditLog } from "../db/schema.ts";
import { type LogFilter, matches } from "../logs/store.ts";

const Filter = z.object({
  source: z.enum(LOG_SOURCES).optional(),
  category: z.enum(LOG_CATEGORIES as [LogCategory, ...LogCategory[]]).optional(),
  level: z.enum(LOG_LEVELS).optional(),
  user: z.string().max(64).optional(),
  q: z.string().max(200).optional(),
  requestId: z.uuid().optional(),
});

/**
 * Signed-in pages may send a batch every few seconds; anonymous ones (sign-in page) far less.
 * `CLIENT_LOG_RATE_PER_MIN` (60) sets the signed-in limit; anonymous is a sixth of it.
 */
export const clientLogRate = (perMinute: number) => ({
  signedIn: perMinute,
  anonymous: Math.max(1, Math.floor(perMinute / 6)),
});

export const logRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, logs } = app;
  const rate = clientLogRate(app.config.clientLogRatePerMinute);

  app.post(
    "/api/logs/client",
    {
      config: {
        access: "public",
        audit: false,
        csrf: false,
        rateLimit: {
          max: (req) => (req.user ? rate.signedIn : rate.anonymous),
          timeWindow: "1 minute",
          keyGenerator: (req) => (req.user ? `user:${req.user.id}` : `ip:${req.ip}`),
        },
      },
      bodyLimit: 128 * 1024,
      schema: { body: ClientLogBatch },
    },
    async (req, reply) => {
      const { sessionId, events } = req.body;
      for (const e of events) {
        logs.append({
          source: "client",
          category: e.category,
          level: e.level,
          summary: e.summary,
          page: e.page ?? null,
          requestId: e.requestId ?? null,
          // Who sent it comes from the session cookie, never from the event.
          user: req.user?.username ?? null,
          role: req.user?.role ?? null,
          data: { ...(e.data ?? {}), clientTs: e.ts, sessionId },
        });
      }
      return reply.code(204).send();
    },
  );

  app.get(
    "/api/logs",
    {
      ...ACCESS.admin,
      schema: {
        querystring: Filter.extend({
          before: z.string().max(80).optional(),
          limit: z.coerce.number().int().min(1).max(1000).default(200),
        }),
      },
    },
    async (req) => {
      const { limit, ...f } = req.query;
      return logs.query(f as LogFilter, limit);
    },
  );

  app.get(
    "/api/logs/export",
    { ...ACCESS.admin, schema: { querystring: Filter } },
    async (req, reply) => {
      const { entries } = logs.query(req.query as LogFilter, 50_000);
      void reply
        .header("content-type", "application/x-ndjson; charset=utf-8")
        .header("content-disposition", 'attachment; filename="coachpotato-logs.ndjson"');
      return entries.map((e) => JSON.stringify(e)).join("\n") + (entries.length ? "\n" : "");
    },
  );

  /** Everything recorded for one request: server lines, browser events and audit rows. */
  app.get(
    "/api/logs/request/:id",
    { ...ACCESS.admin, schema: { params: z.object({ id: z.uuid() }) } },
    async (req) => ({
      requestId: req.params.id,
      logs: logs.query({ requestId: req.params.id }, 500).entries.reverse(),
      audit: db
        .select()
        .from(auditLog)
        .where(eq(auditLog.requestId, req.params.id))
        .orderBy(asc(auditLog.id))
        .all(),
    }),
  );

  /** Live view (SSE): every new entry matching the filter, plus a heartbeat. */
  app.get(
    "/api/logs/stream",
    { ...ACCESS.admin, schema: { querystring: Filter } },
    async (req, reply) => {
      const f = req.query as LogFilter;
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-request-id": req.id,
        "x-accel-buffering": "no",
      });
      res.write(": connected\n\n");
      const off = logs.subscribe((e) => {
        if (matches(e, f)) res.write(`id: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`);
      });
      const beat = setInterval(() => res.write(": ping\n\n"), 15_000);
      beat.unref();
      req.raw.on("close", () => {
        off();
        clearInterval(beat);
      });
    },
  );
};
