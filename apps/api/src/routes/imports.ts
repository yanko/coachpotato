/** ING-4: multipart upload with dry run; ING-6: conflicts are listed under /api/conflicts. */
import { desc } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS, audit, auditContext } from "../app.ts";
import { sourceFiles } from "../db/schema.ts";
import { type ImportResult, importFile } from "../ingest/index.ts";

const Query = z.object({
  /** Defaults to a dry run: committing is always explicit. */
  dryRun: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  sensor: z.string().trim().min(1).max(64).optional(),
});

export const importRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config } = app;

  app.post(
    "/api/imports",
    { ...ACCESS.editor, schema: { querystring: Query } },
    async (req, reply) => {
      if (!req.isMultipart())
        return reply.code(415).send({ error: "Send files as multipart/form-data" });
      const results: ImportResult[] = [];
      const ctx = auditContext(req);
      for await (const part of req.files()) {
        const bytes = await part.toBuffer();
        results.push(
          await importFile(db, {
            configDir: config.configDir,
            filename: part.filename,
            bytes,
            sensor: req.query.sensor,
            dryRun: req.query.dryRun,
            audit: ctx,
          }),
        );
      }
      if (results.length === 0) return reply.code(400).send({ error: "No files in the upload" });
      if (req.query.dryRun) {
        audit(req, reply, {
          action: "import.dry_run",
          entityType: "upload",
          after: results.map((r) => ({ filename: r.filename, sha256: r.sha256, status: r.status })),
        });
      }
      return { dryRun: req.query.dryRun, files: results };
    },
  );

  /**
   * The newest import, for pages to notice data that arrived without them (the inbox watcher,
   * another user): the web app checks it every few seconds and refreshes when it changes.
   */
  app.get("/api/imports/latest", { ...ACCESS.viewer }, async () => {
    const f = db
      .select({
        importOrder: sourceFiles.importOrder,
        filename: sourceFiles.filename,
        importedAt: sourceFiles.importedAt,
        importedBy: sourceFiles.importedBy,
      })
      .from(sourceFiles)
      .orderBy(desc(sourceFiles.importOrder))
      .limit(1)
      .get();
    return { latest: f ?? null };
  });

  app.get("/api/imports", { ...ACCESS.viewer }, async () => ({
    files: db
      .select()
      .from(sourceFiles)
      .orderBy(desc(sourceFiles.importOrder))
      .all()
      .map(({ statsJson, sensorIdsJson, ...f }) => ({
        ...f,
        sensors: JSON.parse(sensorIdsJson) as string[],
        stats: JSON.parse(statsJson) as unknown,
      })),
  }));
};
