/**
 * The CLI's channel to a running server (SPEC OPS-5): `coachpotato <command>` inside the container
 * reads CONFIG_DIR/control.json and calls these routes over loopback with its token, so the
 * server (which holds the database open) does the work. No session; loopback + token only.
 */
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS } from "../app.ts";
import type { Actor } from "../audit.ts";
import {
  createBackup,
  factoryReset,
  OpsError,
  rebuildFromRaw,
  resetAdminPassword,
  restoreBackup,
} from "../ops/index.ts";

const CLI: Actor = { type: "system", name: "cli" };
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const controlRoutes =
  (token: string | undefined): FastifyPluginAsyncZod =>
  async (app) => {
    const ctx = app.ops;
    // onRequest, like the role check: a wrong token gets 403 before validation could answer 400.
    app.addHook("onRequest", async (req, reply) => {
      const given = req.headers["x-coachpotato-control"];
      const ok =
        token !== undefined &&
        typeof given === "string" &&
        same(given, token) &&
        LOOPBACK.has(req.socket.remoteAddress ?? "");
      if (!ok) return reply.code(403).send({ error: "Forbidden" });
    });

    app.post(
      "/api/control/:command",
      {
        ...ACCESS.control,
        schema: {
          params: z.object({
            command: z.enum([
              "backup",
              "restore",
              "rebuild",
              "factory-reset",
              "reset-admin-password",
            ]),
          }),
          body: z
            .object({
              file: z.string().optional(),
              confirm: z.string().optional(),
              username: z.string().optional(),
            })
            .default({}),
        },
      },
      async (req, reply) => {
        req.auditWritten = true; // every command writes its own audit rows
        const a = { actor: CLI, ip: req.ip, requestId: req.id };
        try {
          switch (req.params.command) {
            case "backup":
              return createBackup(ctx, "cli", a);
            case "restore": {
              if (!req.body.file) throw new OpsError("restore needs a file path");
              return restoreBackup(ctx, readFileSync(req.body.file), a, `cli:${req.body.file}`);
            }
            case "rebuild":
              return await rebuildFromRaw(ctx, a);
            case "factory-reset":
              return factoryReset(ctx, req.body.confirm ?? "", a);
            case "reset-admin-password":
              return await resetAdminPassword(ctx, req.body.username, a);
          }
        } catch (e) {
          if (
            !(e instanceof OpsError) &&
            !(e instanceof Error && "code" in e && e.code === "ENOENT")
          )
            throw e;
          return reply
            .code(e instanceof OpsError ? e.statusCode : 404)
            .send({ error: (e as Error).message });
        }
      },
    );
  };
