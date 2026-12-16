import { randomUUID } from "node:crypto";
import { type Access, roleAtLeast } from "@coachpotato/schema";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, { type FastifyReply, type FastifyRequest, type RouteOptions } from "fastify";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { type Actor, type AuditEntry, writeAudit } from "./audit.ts";
import { CSRF_HEADER, lookupSession, SESSION_COOKIE, type SessionUser } from "./auth/sessions.ts";
import type { Config } from "./config.ts";
import type { Db, DbHandle } from "./db/index.ts";
import type { OpsContext } from "./ops/index.ts";
import { adjustRoutes } from "./routes/adjust.ts";
import { analyticsRoutes } from "./routes/analytics.ts";
import { auditRoutes } from "./routes/audit.ts";
import { authRoutes } from "./routes/auth.ts";
import { billRoutes } from "./routes/bills.ts";
import { coachRoutes } from "./routes/coach.ts";
import { controlRoutes } from "./routes/control.ts";
import { dataRoutes } from "./routes/data.ts";
import { exportRoutes } from "./routes/export.ts";
import { importRoutes } from "./routes/imports.ts";
import { inboxRoutes } from "./routes/inbox.ts";
import { maintenanceRoutes } from "./routes/maintenance.ts";
import { meterRoutes } from "./routes/meter.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { userRoutes } from "./routes/users.ts";

import { APP_VERSION } from "./version.ts";

/** @fastify/swagger-ui's `staticCSP: true` policy without `upgrade-insecure-requests` (see helmet above). */
const SWAGGER_CSP =
  "default-src 'self'; base-uri 'self'; font-src 'self' https: data:; frame-ancestors 'self'; img-src 'self' data: validator.swagger.io; object-src 'none'; script-src 'self'; script-src-attr 'none'; style-src 'self' https:";

export { APP_VERSION };

declare module "fastify" {
  interface FastifyRequest {
    user: SessionUser | null;
    auditWritten: boolean;
  }
  interface FastifyContextConfig {
    /** Who may call this route (AUTH-3). Every route declares one; see `ACCESS` in app.ts. */
    access?: Access;
  }
  interface FastifyInstance {
    db: Db;
    config: Config;
    ops: OpsContext;
  }
}

export const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function actorOf(req: FastifyRequest): Actor {
  return req.user
    ? { type: "user", id: req.user.id, name: req.user.username, role: req.user.role }
    : { type: "anonymous" };
}

/** Write an audit row for this request (AUD-1). Marks the request as audited. */
export function audit(
  req: FastifyRequest,
  reply: FastifyReply,
  e: Omit<AuditEntry, "actor" | "ip" | "requestId" | "statusCode"> & { actor?: Actor },
): void {
  writeAudit(req.server.db, {
    ...e,
    actor: e.actor ?? actorOf(req),
    ip: req.ip,
    requestId: req.id,
    statusCode: reply.statusCode,
  });
  req.auditWritten = true;
}

/** Fields of the audit context for code (like imports) that writes its own audit rows. */
export function auditContext(req: FastifyRequest) {
  req.auditWritten = true;
  return { actor: actorOf(req), ip: req.ip, requestId: req.id };
}

export function requireUser(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  if (!req.user) {
    void reply.code(401).send({ error: "Sign in required" });
    return null;
  }
  return req.user;
}

/** Route options for each access level, e.g. `app.get(url, { ...ACCESS.viewer }, handler)`. */
export const ACCESS = {
  public: { config: { access: "public" } },
  viewer: { config: { access: "viewer" } },
  editor: { config: { access: "editor" } },
  admin: { config: { access: "admin" } },
  control: { config: { access: "control" } },
} as const satisfies Record<Access, { config: { access: Access } }>;

/**
 * Routes added by plugins (API docs, static web files) can't declare `access` themselves; they
 * are public. Any other route without `access` is refused (fail closed).
 */
export const PLUGIN_PUBLIC = (url: string) =>
  url.startsWith("/api/docs") || !url.startsWith("/api/");

/** AUTH-3: the role check, run for every request before body validation. */
export function checkAccess(req: FastifyRequest, reply: FastifyReply) {
  const url = req.routeOptions.url;
  if (url === undefined) return; // no route matched: 404 handler
  const access = req.routeOptions.config.access ?? (PLUGIN_PUBLIC(url) ? "public" : undefined);
  if (access === undefined) {
    req.log.error({ url }, "route has no access policy");
    return reply.code(500).send({ error: `Route ${url} has no access policy` });
  }
  if (access === "public" || access === "control") return;
  if (!req.user) return reply.code(401).send({ error: "Sign in required" });
  if (!roleAtLeast(req.user.role, access)) {
    return reply.code(403).send({ error: `Needs the ${access} role or higher` });
  }
}

/** Compare origins through URL so default ports (:80, :443) don't matter. */
export function sameOrigin(origin: string, self: string): boolean {
  try {
    return new URL(origin).origin === new URL(self).origin;
  } catch {
    return false;
  }
}

/** Fastify takes a hop count at runtime but its types don't; a function is the typed form. */
function trustProxyOption(v: Config["trustProxy"]) {
  return typeof v === "number" ? (_addr: string, hop: number) => hop < v : v;
}

export interface BuildOptions {
  /** Called for every route as it's registered (tests use it to enumerate routes). */
  onRoute?: (r: RouteOptions) => void;
  /** Token the CLI presents on /api/control/* (main.ts writes it to CONFIG_DIR/control.json). */
  controlToken?: string;
}

export async function buildApp(handle: DbHandle, config: Config, opts: BuildOptions = {}) {
  const db = handle.db;
  const app = Fastify({
    logger:
      config.logLevel === "silent"
        ? false
        : {
            level: config.logLevel,
            redact: [
              "req.headers.cookie",
              "req.headers.authorization",
              `req.headers["${CSRF_HEADER}"]`,
            ],
          },
    trustProxy: trustProxyOption(config.trustProxy),
    // Never trust a client-supplied request ID: it ends up in the audit log.
    requestIdHeader: false,
    genReqId: () => randomUUID(),
    bodyLimit: 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();

  app.decorate("db", db);
  app.decorate("config", config);
  app.decorate("ops", { handle, configDir: config.configDir, backupCopyDir: config.backupCopyDir });
  app.decorateRequest("user", null);
  app.decorateRequest("auditWritten", false);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  if (opts.onRoute) app.addHook("onRoute", opts.onRoute);

  // Served over plain HTTP on a LAN address (e.g. http://192.0.2.10:8080). Helmet's default CSP
  // has `upgrade-insecure-requests`, which makes the browser fetch every asset over https:
  // nothing loads and the page stays blank. Browsers exempt localhost, so local tests didn't see
  // it. HSTS is off for the same reason: a TLS proxy in front can add it.
  await app.register(helmet, {
    global: true,
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } },
    strictTransportSecurity: false,
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(multipart, { limits: { fileSize: config.uploadMaxBytes, files: 20 } });
  await app.register(swagger, {
    openapi: { info: { title: "Coach Potato API", version: APP_VERSION } },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: "/api/docs", staticCSP: SWAGGER_CSP });

  // Session lookup, then CSRF for mutating requests, then the route's role (AUTH-3).
  app.addHook("onRequest", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    req.user = token ? lookupSession(db, token) : null;
    if (!MUTATING.has(req.method)) return;
    const origin = req.headers.origin;
    if (origin && origin !== "null") {
      if (!sameOrigin(origin, `${req.protocol}://${req.host}`)) {
        return reply.code(403).send({ error: "Cross-origin request refused" });
      }
    }
    if (req.user && req.headers[CSRF_HEADER] !== req.user.csrfToken) {
      return reply.code(403).send({ error: "Missing or invalid CSRF token" });
    }
  });
  // In onRequest, so a refused role gets 401/403 before validation could answer 400.
  app.addHook("onRequest", async (req, reply) => checkAccess(req, reply));

  // AUD-1 backstop: every mutating request leaves an audit row, even when it was refused
  // before reaching a handler (401/403/404/429) or the handler forgot to write one.
  app.addHook("onSend", async (req, reply, payload) => {
    void reply.header("x-request-id", req.id);
    if (MUTATING.has(req.method) && !req.auditWritten) {
      const ok = reply.statusCode < 400;
      writeAudit(db, {
        actor: actorOf(req),
        ip: req.ip,
        requestId: req.id,
        statusCode: reply.statusCode,
        action: ok ? "request.unaudited" : "request.rejected",
        entityType: "http",
        entityId: `${req.method} ${req.routeOptions.url ?? req.url.split("?")[0]}`,
      });
      req.auditWritten = true;
      if (ok) req.log.warn({ url: req.url }, "mutating route without an explicit audit row");
    }
    return payload;
  });

  app.get("/api/health", { ...ACCESS.public }, async () => ({ ok: true, version: APP_VERSION }));

  await app.register(authRoutes);
  await app.register(importRoutes);
  await app.register(dataRoutes);
  await app.register(auditRoutes);
  await app.register(analyticsRoutes);
  await app.register(inboxRoutes);
  await app.register(settingsRoutes);
  await app.register(adjustRoutes);
  await app.register(maintenanceRoutes);
  await app.register(exportRoutes);
  await app.register(billRoutes);
  await app.register(meterRoutes);
  await app.register(coachRoutes);
  await app.register(userRoutes);
  await app.register(controlRoutes(opts.controlToken));

  // Production: the built web app on the same port, with SPA fallback for client routes.
  if (config.webDist) {
    await app.register(fastifyStatic, { root: config.webDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/")) {
        return reply.header("cache-control", "no-cache").sendFile("index.html");
      }
      return reply.code(404).send({ error: "Not found" });
    });
  }
  return app;
}
