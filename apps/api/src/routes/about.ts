/**
 * About Coach Potato: the build, the open-source components and (admins) the runtime.
 * Viewers and editors get the same response without the `runtime` block.
 */
import { existsSync, readFileSync } from "node:fs";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { aboutResponse, NOTICES_FILE } from "../about/index.ts";
import { ACCESS } from "../app.ts";

export const aboutRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get("/api/about", { ...ACCESS.viewer }, async (req) =>
    aboutResponse(app, req.user?.role === "admin"),
  );

  app.get("/api/about/notices", { ...ACCESS.viewer }, async (_req, reply) => {
    if (!existsSync(NOTICES_FILE)) return reply.code(404).send({ error: "Not found" });
    return reply
      .type("text/plain; charset=utf-8")
      .header("cache-control", "no-cache")
      .send(readFileSync(NOTICES_FILE, "utf8"));
  });
};
