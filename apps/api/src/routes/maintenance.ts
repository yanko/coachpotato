/**
 * Backup, restore, rebuild and factory reset for admins (SPEC §4.10). Destructive actions need
 * an explicit confirmation in the request and report the automatic backup they took.
 */
import { createReadStream, readFileSync } from "node:fs";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS, audit, auditContext } from "../app.ts";
import { clearData, clearDataPreview, resetAll, resetAllPreview } from "../ops/clean.ts";
import {
  backupPath,
  createBackup,
  exportDatabase,
  factoryReset,
  listBackups,
  maintenanceInfo,
  OpsError,
  rebuildFromRaw,
  restoreBackup,
} from "../ops/index.ts";

/** Turn an OpsError into a 4xx with an audit row; rethrow anything else. */
function refuse(req: FastifyRequest, reply: FastifyReply, action: string, e: unknown) {
  if (!(e instanceof OpsError)) throw e;
  reply.code(e.statusCode);
  audit(req, reply, { action, entityType: "maintenance", after: { error: e.message } });
  return { error: e.message };
}

const Confirm = z.object({ confirm: z.literal(true, { message: "Confirm the action" }) });

export const maintenanceRoutes: FastifyPluginAsyncZod = async (app) => {
  const ctx = app.ops;

  app.get("/api/maintenance", { ...ACCESS.admin }, async () => ({
    info: maintenanceInfo(ctx),
    backups: listBackups(ctx),
  }));

  app.post("/api/backups", { ...ACCESS.admin }, async (req, reply) => {
    const b = createBackup(ctx, "manual", auditContext(req));
    return reply.code(201).send(b);
  });

  app.get(
    "/api/backups/:name/download",
    { ...ACCESS.admin, schema: { params: z.object({ name: z.string().max(200) }) } },
    async (req, reply) => {
      try {
        const p = backupPath(ctx, req.params.name);
        return reply
          .header("content-type", "application/zip")
          .header("content-disposition", `attachment; filename="${req.params.name}"`)
          .send(createReadStream(p));
      } catch (e) {
        if (!(e instanceof OpsError)) throw e;
        return reply.code(e.statusCode).send({ error: e.message });
      }
    },
  );

  /** v0.6.1: the database as a .sqlite file; credentials blanked unless `copy=full`. */
  app.get(
    "/api/maintenance/database",
    {
      ...ACCESS.admin,
      schema: {
        querystring: z.object({
          copy: z.enum(["without-credentials", "full"]).default("without-credentials"),
        }),
      },
    },
    async (req, reply) => {
      const { filename, bytes } = exportDatabase(
        ctx,
        { full: req.query.copy === "full" },
        auditContext(req),
      );
      return reply
        .header("content-type", "application/vnd.sqlite3")
        .header("content-disposition", `attachment; filename="${filename}"`)
        .header("cache-control", "no-store")
        .send(bytes);
    },
  );

  /** Restore one of the backups in the backups folder. */
  app.post(
    "/api/backups/:name/restore",
    { ...ACCESS.admin, schema: { params: z.object({ name: z.string().max(200) }), body: Confirm } },
    async (req, reply) => {
      try {
        const bytes = readFileSync(backupPath(ctx, req.params.name));
        return restoreBackup(ctx, bytes, auditContext(req), req.params.name);
      } catch (e) {
        return refuse(req, reply, "backup.restore_rejected", e);
      }
    },
  );

  /** Restore an uploaded backup zip (`?confirm=true`, one multipart file). */
  app.post(
    "/api/backups/restore-upload",
    {
      ...ACCESS.admin,
      schema: {
        querystring: z.object({ confirm: z.literal("true", { message: "Confirm the action" }) }),
      },
    },
    async (req, reply) => {
      try {
        if (!req.isMultipart()) throw new OpsError("Send the backup as multipart/form-data", 415);
        const file = await req.file();
        if (!file) throw new OpsError("No file in the upload");
        const bytes = await file.toBuffer();
        return restoreBackup(ctx, bytes, auditContext(req), `upload:${file.filename}`);
      } catch (e) {
        return refuse(req, reply, "backup.restore_rejected", e);
      }
    },
  );

  app.post(
    "/api/maintenance/rebuild",
    { ...ACCESS.editor, schema: { body: Confirm } },
    async (req, reply) => {
      try {
        return await rebuildFromRaw(ctx, auditContext(req));
      } catch (e) {
        return refuse(req, reply, "data.rebuild_rejected", e);
      }
    },
  );

  // EFC-11: the two clean slates. GET previews from the live database; POST runs (backup first).
  app.get("/api/maintenance/clear-data", { ...ACCESS.admin }, async () => clearDataPreview(ctx));
  app.post(
    "/api/maintenance/clear-data",
    { ...ACCESS.admin, schema: { body: Confirm } },
    async (req, reply) => {
      try {
        return clearData(ctx, auditContext(req));
      } catch (e) {
        return refuse(req, reply, "system.clear_data_rejected", e);
      }
    },
  );
  app.get("/api/maintenance/reset-all", { ...ACCESS.admin }, async () => resetAllPreview(ctx));
  app.post(
    "/api/maintenance/reset-all",
    { ...ACCESS.admin, schema: { body: z.object({ confirm: z.string().max(100) }) } },
    async (req, reply) => {
      try {
        return resetAll(ctx, req.body.confirm, auditContext(req));
      } catch (e) {
        return refuse(req, reply, "system.reset_all_rejected", e);
      }
    },
  );

  app.post(
    "/api/maintenance/factory-reset",
    { ...ACCESS.admin, schema: { body: z.object({ confirm: z.string().max(100) }) } },
    async (req, reply) => {
      try {
        const r = factoryReset(ctx, req.body.confirm, auditContext(req));
        // The session the request came with no longer exists.
        void reply.clearCookie("coachpotato_session", { path: "/" });
        return r;
      } catch (e) {
        return refuse(req, reply, "system.factory_reset_rejected", e);
      }
    },
  );
};
