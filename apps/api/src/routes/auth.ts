/** AUTH-1 (first-run admin) and AUTH-2 (sessions, password change, rate limit, lockout). */
import { count, eq } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS, audit, requireUser } from "../app.ts";
import {
  dummyHash,
  hashPassword,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  verifyPassword,
} from "../auth/password.ts";
import {
  createSession,
  deleteOtherSessions,
  deleteSession,
  SESSION_COOKIE,
} from "../auth/sessions.ts";
import type { Config } from "../config.ts";
import { users } from "../db/schema.ts";

export const Username = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._@-]+$/, "Letters, digits and . _ @ - only");
export const Password = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);
const Credentials = z.object({ username: Username, password: Password });
const LoginBody = z.object({
  username: z.string().max(64),
  password: z.string().max(PASSWORD_MAX_LENGTH),
});

const LOGIN_FAILED = "Invalid username or password, or the account is temporarily locked";
/** Login, setup, password and invite/reset links: `AUTH_RATE_PER_MIN` (10) requests a minute per IP. */
export const authRate = (config: Config) => ({
  max: config.authRatePerMinute,
  timeWindow: "1 minute",
});

/** Start a session: sets the cookie and returns the CSRF token for the response body. */
export function startSession(req: FastifyRequest, reply: FastifyReply, userId: number): string {
  const { db, config } = req.server;
  const s = createSession(db, userId, config.sessionTtlHours, {
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });
  void reply.setCookie(SESSION_COOKIE, s.token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: req.protocol === "https",
    expires: s.expiresAt,
  });
  return s.csrfToken;
}

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config } = app;
  const RATE = authRate(config);
  const hasUsers = () => (db.select({ n: count() }).from(users).get()?.n ?? 0) > 0;

  app.get("/api/setup", { ...ACCESS.public }, async () => ({ needsSetup: !hasUsers() }));

  app.post(
    "/api/setup",
    { schema: { body: Credentials }, config: { access: "public", rateLimit: RATE } },
    async (req, reply) => {
      const hash = await hashPassword(req.body.password);
      const created = db.transaction((tx) => {
        // Checked inside the write transaction, so two racing requests can't both win.
        if ((tx.select({ n: count() }).from(users).get()?.n ?? 0) > 0) return null;
        return tx
          .insert(users)
          .values({
            username: req.body.username,
            passwordHash: hash,
            role: "admin",
            createdAt: new Date().toISOString(),
          })
          .returning()
          .get();
      });
      if (!created) return reply.code(409).send({ error: "Setup is already complete" });
      const csrfToken = startSession(req, reply, created.id);
      reply.code(201);
      audit(req, reply, {
        actor: { type: "user", id: created.id, name: created.username, role: created.role },
        action: "auth.setup_admin",
        entityType: "user",
        entityId: created.id,
        after: { username: created.username, role: created.role },
      });
      return {
        user: { id: created.id, username: created.username, role: created.role },
        csrfToken,
      };
    },
  );

  app.post(
    "/api/auth/login",
    { schema: { body: LoginBody }, config: { access: "public", rateLimit: RATE } },
    async (req, reply) => {
      const now = new Date();
      const u = db.select().from(users).where(eq(users.username, req.body.username)).get();
      const ok = await verifyPassword(u?.passwordHash ?? (await dummyHash()), req.body.password);
      const locked = !!u?.lockedUntil && u.lockedUntil > now.toISOString();
      if (!u || !ok || locked || u.disabledAt) {
        let action = "auth.login_failed";
        if (u && !ok && !locked) {
          const failed = u.failedLogins + 1;
          const lock = failed >= config.loginMaxFailed;
          db.update(users)
            .set({
              failedLogins: lock ? 0 : failed,
              lockedUntil: lock
                ? new Date(now.getTime() + config.loginLockMinutes * 60_000).toISOString()
                : u.lockedUntil,
            })
            .where(eq(users.id, u.id))
            .run();
          if (lock) action = "auth.lockout";
        } else if (locked) action = "auth.login_while_locked";
        reply.code(401);
        audit(req, reply, {
          actor: { type: "anonymous", name: req.body.username.slice(0, 64) },
          action,
          entityType: "user",
          entityId: u?.id ?? null,
        });
        return { error: LOGIN_FAILED };
      }
      db.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, u.id)).run();
      const csrfToken = startSession(req, reply, u.id);
      audit(req, reply, {
        actor: { type: "user", id: u.id, name: u.username, role: u.role },
        action: "auth.login",
        entityType: "user",
        entityId: u.id,
      });
      return { user: { id: u.id, username: u.username, role: u.role }, csrfToken };
    },
  );

  app.post("/api/auth/logout", { ...ACCESS.public }, async (req, reply) => {
    if (req.user) deleteSession(db, req.user.sessionHash);
    audit(req, reply, {
      action: "auth.logout",
      entityType: "user",
      entityId: req.user?.id ?? null,
      after: { hadSession: !!req.user },
    });
    void reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/api/auth/me", { ...ACCESS.viewer }, async (req, reply) => {
    const u = requireUser(req, reply);
    if (!u) return reply;
    return { user: { id: u.id, username: u.username, role: u.role }, csrfToken: u.csrfToken };
  });

  app.post(
    "/api/auth/password",
    {
      schema: {
        body: z.object({
          currentPassword: z.string().max(PASSWORD_MAX_LENGTH),
          newPassword: Password,
        }),
      },
      config: { access: "viewer", rateLimit: RATE },
    },
    async (req, reply) => {
      const su = requireUser(req, reply);
      if (!su) return reply;
      const u = db.select().from(users).where(eq(users.id, su.id)).get();
      if (!u || !(await verifyPassword(u.passwordHash, req.body.currentPassword))) {
        reply.code(403);
        audit(req, reply, {
          action: "auth.password_change_failed",
          entityType: "user",
          entityId: su.id,
        });
        return { error: "Current password is wrong" };
      }
      const hash = await hashPassword(req.body.newPassword);
      db.update(users).set({ passwordHash: hash }).where(eq(users.id, u.id)).run();
      const ended = deleteOtherSessions(db, u.id, su.sessionHash);
      audit(req, reply, {
        action: "auth.password_change",
        entityType: "user",
        entityId: u.id,
        after: { otherSessionsEnded: ended },
      });
      return { ok: true, otherSessionsEnded: ended };
    },
  );
};
