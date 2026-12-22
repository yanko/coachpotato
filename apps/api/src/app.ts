import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type Access, roleAtLeast } from "@coachpotato/schema";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, {
  type FastifyReply,
  type FastifyRequest,
  LogController,
  type RouteOptions,
} from "fastify";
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
import { cleanUrl } from "./logs/redact.ts";
import { type LogEntry, LogStore } from "./logs/store.ts";
import type { OpsContext } from "./ops/index.ts";
import { type FetchOptions, fixtureFetch } from "./rates/fetch.ts";
import { aboutRoutes } from "./routes/about.ts";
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
import { logRoutes } from "./routes/logs.ts";
import { maintenanceRoutes } from "./routes/maintenance.ts";
import { meterRoutes } from "./routes/meter.ts";
import { rateRoutes } from "./routes/rates.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { statementRoutes } from "./routes/statements.ts";
import { userRoutes } from "./routes/users.ts";
import { getSetting } from "./settings.ts";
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
    /**
     * `false` for a mutating route that changes no data and writes no audit row (only the
     * browser log ingest, LOG-2). The audit test lists every such route.
     */
    audit?: false;
    /**
     * `false` skips the CSRF token check (the Origin check still applies). Only for the browser
     * log ingest, which `sendBeacon` posts without custom headers; it changes no data.
     */
    csrf?: false;
  }
  interface FastifyInstance {
    db: Db;
    config: Config;
    ops: OpsContext;
    logs: LogStore;
    /** How rate sources are fetched (tests inject a fake; see rates/fetch.ts). */
    rateFetch: FetchOptions;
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
  /** Copy server log lines to stdout (default true; tests turn it off). */
  logEcho?: boolean;
  /** Rate-source fetching (tests): resolver and transport instead of DNS and https. */
  rateFetch?: FetchOptions;
}

/** Requests kept off the Logs page (they still reach stdout): the log routes and health checks. */
const QUIET_ROUTE = (url: string | undefined) =>
  !url ||
  url.startsWith("/api/logs") ||
  url === "/api/health" ||
  // Static files (the SPA's JS, CSS, icons): stdout only.
  !url.startsWith("/api/");

const PINO_LEVEL = (n: number) =>
  n >= 50 ? "error" : n >= 40 ? "warn" : n >= 30 ? "info" : "debug";

/** A pino line (stdout) as a log entry: errors, inbox imports and other system messages. */
function pinoToEntry(line: string): Omit<LogEntry, "id" | "ts"> | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  const msg = String(o.msg ?? "");
  if (msg === "request completed" || msg === "incoming request") return null; // stored by onResponse
  const level = PINO_LEVEL(Number(o.level ?? 30));
  const { level: _l, time: _t, pid: _p, hostname: _h, msg: _m, reqId, ...data } = o;
  const err = data.err as { message?: string } | undefined;
  return {
    source: "server",
    category: level === "error" ? "error" : /inbox|import/i.test(msg) ? "import" : "system",
    level,
    summary: msg || err?.message || "(no message)",
    requestId: typeof reqId === "string" ? reqId : null,
    ...(Object.keys(data).length ? { data } : {}),
  };
}

export async function buildApp(handle: DbHandle, config: Config, opts: BuildOptions = {}) {
  const db = handle.db;
  // LOG-1: files in CONFIG_DIR/logs, retention from settings (read each time, so edits apply).
  const logs = new LogStore({
    dir: join(config.configDir, "logs"),
    limits: () => ({
      retentionDays: getSetting(db, "logs.retentionDays"),
      maxBytes: getSetting(db, "logs.maxMb") * 1024 * 1024,
    }),
    onWriteError: (e) =>
      console.warn(`coachpotato: can't write log files (${e.message}); logs stay in memory`),
  });
  const echo = opts.logEcho ?? true;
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
            // stdout as before (Unraid's docker logs), and every line into the log store.
            stream: {
              write(line: string) {
                if (echo) process.stdout.write(line);
                const e = pinoToEntry(line);
                if (e) logs.append(e);
              },
            },
          },
    // One line per request, written by the onResponse hook below (query values removed).
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: trustProxyOption(config.trustProxy),
    // Never trust a client-supplied request ID: it ends up in the audit log.
    requestIdHeader: false,
    genReqId: () => randomUUID(),
    bodyLimit: 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();

  app.decorate("db", db);
  app.decorate("config", config);
  app.decorate("ops", { handle, configDir: config.configDir, backupCopyDir: config.backupCopyDir });
  app.decorate("logs", logs);
  app.decorate(
    "rateFetch",
    opts.rateFetch ?? (config.rateFixturesDir ? fixtureFetch(config.rateFixturesDir) : {}),
  );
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
    if (
      req.user &&
      req.routeOptions.config?.csrf !== false &&
      req.headers[CSRF_HEADER] !== req.user.csrfToken
    ) {
      return reply.code(403).send({ error: "Missing or invalid CSRF token" });
    }
  });
  // In onRequest, so a refused role gets 401/403 before validation could answer 400.
  app.addHook("onRequest", async (req, reply) => checkAccess(req, reply));

  // AUD-1 backstop: every mutating request leaves an audit row, even when it was refused
  // before reaching a handler (401/403/404/429) or the handler forgot to write one.
  app.addHook("onSend", async (req, reply, payload) => {
    void reply.header("x-request-id", req.id);
    if (MUTATING.has(req.method) && !req.auditWritten && req.routeOptions.config?.audit !== false) {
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

  // LOG-1: one line per request, to stdout and the log store (with the user, for the Logs page).
  app.addHook("onResponse", async (req, reply) => {
    const ms = Math.round(reply.elapsedTime);
    const status = reply.statusCode;
    const path = cleanUrl(req.url);
    req.log.info(
      { req: { method: req.method, url: path }, res: { statusCode: status }, responseTime: ms },
      "request completed",
    );
    if (QUIET_ROUTE(req.routeOptions.url)) return;
    logs.append({
      source: "server",
      category: "http",
      level: status >= 500 ? "error" : status >= 400 ? "warn" : "info",
      summary: `${req.method} ${path} → ${status} in ${ms} ms`,
      user: req.user?.username ?? null,
      role: req.user?.role ?? null,
      requestId: req.id,
      data: { method: req.method, route: req.routeOptions.url ?? null, status, ms, ip: req.ip },
    });
  });

  app.get("/api/health", { ...ACCESS.public }, async () => ({ ok: true, version: APP_VERSION }));

  await app.register(authRoutes);
  await app.register(aboutRoutes);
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
  await app.register(statementRoutes);
  await app.register(userRoutes);
  await app.register(logRoutes);
  await app.register(rateRoutes);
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
