/** Tenant statements API (SPEC §4.16): draft / preview / issue / void / re-issue / download. */
import { CoachFixedCharge } from "@coachpotato/schema";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS, actorOf } from "../app.ts";
import {
  createDraft,
  deleteDraft,
  downloadStatement,
  getStatement,
  issueStatement,
  listStatements,
  previewStatement,
  reissueStatement,
  StatementError,
  statementOptions,
  updateDraft,
  voidStatement,
} from "../statements/service.ts";

const isoDate = z.iso.date();
const DraftBody = z.object({
  kind: z.enum(["month", "bill", "custom"]),
  from: isoDate,
  to: isoDate,
  fixedCharge: CoachFixedCharge.nullable().optional(),
});

function mapError(e: unknown, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) {
  if (e instanceof StatementError) return reply.code(e.statusCode).send({ error: e.message });
  throw e;
}

function ctx(req: { user: unknown; ip: string; id: string }) {
  return { actor: actorOf(req as never), ip: req.ip, requestId: req.id };
}

export const statementRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  app.get("/api/statements", { ...ACCESS.viewer }, async () => ({
    statements: listStatements(db),
    options: statementOptions(db),
  }));

  app.post(
    "/api/statements",
    {
      ...ACCESS.editor,
      schema: { body: DraftBody },
    },
    async (req, reply) => {
      try {
        const row = createDraft(db, req.body, ctx(req));
        req.auditWritten = true;
        return reply.code(201).send(row);
      } catch (e) {
        return mapError(e, reply);
      }
    },
  );

  app.get(
    "/api/statements/:id",
    {
      ...ACCESS.viewer,
      schema: { params: z.object({ id: z.coerce.number().int().positive() }) },
    },
    async (req, reply) => {
      try {
        getStatement(db, req.params.id);
        return previewStatement(db, req.params.id);
      } catch (e) {
        return mapError(e, reply);
      }
    },
  );

  app.patch(
    "/api/statements/:id",
    {
      ...ACCESS.editor,
      schema: {
        params: z.object({ id: z.coerce.number().int().positive() }),
        body: DraftBody.partial(),
      },
    },
    async (req, reply) => {
      try {
        const row = updateDraft(db, req.params.id, req.body, ctx(req));
        req.auditWritten = true;
        return row;
      } catch (e) {
        return mapError(e, reply);
      }
    },
  );

  app.delete(
    "/api/statements/:id",
    {
      ...ACCESS.editor,
      schema: { params: z.object({ id: z.coerce.number().int().positive() }) },
    },
    async (req, reply) => {
      try {
        const row = deleteDraft(db, req.params.id, ctx(req));
        req.auditWritten = true;
        return row;
      } catch (e) {
        return mapError(e, reply);
      }
    },
  );

  app.get(
    "/api/statements/:id/preview",
    {
      ...ACCESS.viewer,
      schema: { params: z.object({ id: z.coerce.number().int().positive() }) },
    },
    async (req, reply) => {
      try {
        return previewStatement(db, req.params.id);
      } catch (e) {
        return mapError(e, reply);
      }
    },
  );

  app.post(
    "/api/statements/:id/issue",
    {
      ...ACCESS.editor,
      schema: { params: z.object({ id: z.coerce.number().int().positive() }) },
    },
    async (req, reply) => {
      try {
        const result = await issueStatement(db, req.params.id, ctx(req));
        req.auditWritten = true;
        return result;
      } catch (e) {
        return mapError(e, reply);
      }
    },
  );

  app.post(
    "/api/statements/:id/void",
    {
      ...ACCESS.editor,
      schema: {
        params: z.object({ id: z.coerce.number().int().positive() }),
        body: z.object({ reason: z.string().trim().min(3).max(500) }),
      },
    },
    async (req, reply) => {
      try {
        const result = voidStatement(db, req.params.id, req.body.reason, ctx(req));
        req.auditWritten = true;
        return result;
      } catch (e) {
        return mapError(e, reply);
      }
    },
  );

  app.post(
    "/api/statements/:id/reissue",
    {
      ...ACCESS.editor,
      schema: { params: z.object({ id: z.coerce.number().int().positive() }) },
    },
    async (req, reply) => {
      try {
        const result = reissueStatement(db, req.params.id, ctx(req));
        req.auditWritten = true;
        return reply.code(201).send(result);
      } catch (e) {
        return mapError(e, reply);
      }
    },
  );

  app.get(
    "/api/statements/:id/download",
    {
      ...ACCESS.viewer,
      schema: { params: z.object({ id: z.coerce.number().int().positive() }) },
    },
    async (req, reply) => {
      try {
        const { bytes, filename } = downloadStatement(db, req.params.id);
        return reply
          .header("Content-Type", "application/pdf")
          .header("Content-Disposition", `attachment; filename="${filename}"`)
          .send(bytes);
      } catch (e) {
        return mapError(e, reply);
      }
    },
  );
};
