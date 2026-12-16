/**
 * AUTH-3: users, roles, invites and password-reset links. Users are disabled, never deleted.
 * Invite and reset links are one-time tokens an admin copies; nothing is emailed.
 */
import { Role } from "@coachpotato/schema";
import { and, count, eq, isNull, ne } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ACCESS, audit } from "../app.ts";
import { hashPassword } from "../auth/password.ts";
import { tokenHash } from "../auth/sessions.ts";
import {
  expiresIn,
  INVITE_TTL_HOURS,
  LINK_INVALID,
  newToken,
  RESET_TTL_HOURS,
  tokenUsable,
} from "../auth/tokens.ts";
import type { Db } from "../db/index.ts";
import { invites, passwordResets, sessions, users } from "../db/schema.ts";
import { authRate, Password, startSession, Username } from "./auth.ts";

const Id = z.object({ id: z.coerce.number().int().positive() });
const Token = z.string().min(20).max(100);
const LAST_ADMIN = "Coach Potato needs at least one active admin: make another user admin first.";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Active admins other than `userId`. Read inside the write transaction (no race). */
function otherActiveAdmins(tx: Tx, userId: number): number {
  return (
    tx
      .select({ n: count() })
      .from(users)
      .where(and(eq(users.role, "admin"), isNull(users.disabledAt), ne(users.id, userId)))
      .get()?.n ?? 0
  );
}

const userView = (u: typeof users.$inferSelect) => ({
  id: u.id,
  username: u.username,
  role: u.role,
});

export const userRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  const RATE = authRate(app.config);
  // Same connection as the surrounding transaction (better-sqlite3 is synchronous).
  const usernameTaken = (name: string) =>
    !!db.$client.prepare("SELECT 1 FROM users WHERE username = ? COLLATE NOCASE").get(name);

  // ---- admin: users -------------------------------------------------------------------------

  app.get("/api/users", { ...ACCESS.admin }, async () => {
    const now = new Date().toISOString();
    const rows = db.$client
      .prepare(
        `SELECT u.id, u.username, u.role, u.created_at AS createdAt, u.disabled_at AS disabledAt,
                CASE WHEN u.locked_until > ? THEN u.locked_until END AS lockedUntil,
                (SELECT max(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS lastSeenAt,
                (SELECT c.username FROM invites i JOIN users c ON c.id = i.created_by
                  WHERE i.used_by = u.id LIMIT 1) AS invitedBy
           FROM users u ORDER BY u.username COLLATE NOCASE`,
      )
      .all(now);
    return { users: rows };
  });

  app.patch(
    "/api/users/:id",
    { ...ACCESS.admin, schema: { params: Id, body: z.object({ role: Role }) } },
    async (req, reply) => {
      const result = db.transaction((tx) => {
        const u = tx.select().from(users).where(eq(users.id, req.params.id)).get();
        if (!u) return { code: 404 as const };
        if (u.role === req.body.role) return { code: 200 as const, u, changed: false };
        if (u.role === "admin" && !u.disabledAt && otherActiveAdmins(tx, u.id) === 0) {
          return { code: 409 as const };
        }
        tx.update(users).set({ role: req.body.role }).where(eq(users.id, u.id)).run();
        return { code: 200 as const, u, changed: true };
      });
      if (result.code === 404) return reply.code(404).send({ error: "No such user" });
      if (result.code === 409) {
        reply.code(409);
        audit(req, reply, {
          action: "user.role_change_refused",
          entityType: "user",
          entityId: req.params.id,
          after: { role: req.body.role, reason: "last_admin" },
        });
        return { error: LAST_ADMIN };
      }
      audit(req, reply, {
        action: "user.role_change",
        entityType: "user",
        entityId: result.u.id,
        before: { role: result.u.role },
        after: { role: req.body.role, changed: result.changed },
      });
      return { user: { ...userView(result.u), role: req.body.role } };
    },
  );

  app.post(
    "/api/users/:id/disable",
    { ...ACCESS.admin, schema: { params: Id } },
    async (req, reply) => {
      const now = new Date().toISOString();
      const result = db.transaction((tx) => {
        const u = tx.select().from(users).where(eq(users.id, req.params.id)).get();
        if (!u) return { code: 404 as const };
        if (u.disabledAt) return { code: 200 as const, u, sessionsEnded: 0 };
        if (u.role === "admin" && otherActiveAdmins(tx, u.id) === 0) return { code: 409 as const };
        tx.update(users).set({ disabledAt: now }).where(eq(users.id, u.id)).run();
        const ended = tx.delete(sessions).where(eq(sessions.userId, u.id)).run().changes;
        tx.update(passwordResets)
          .set({ revokedAt: now })
          .where(and(eq(passwordResets.userId, u.id), isNull(passwordResets.usedAt)))
          .run();
        return { code: 200 as const, u, sessionsEnded: ended };
      });
      if (result.code === 404) return reply.code(404).send({ error: "No such user" });
      if (result.code === 409) {
        reply.code(409);
        audit(req, reply, {
          action: "user.disable_refused",
          entityType: "user",
          entityId: req.params.id,
          after: { reason: "last_admin" },
        });
        return { error: LAST_ADMIN };
      }
      audit(req, reply, {
        action: "user.disable",
        entityType: "user",
        entityId: result.u.id,
        before: { disabledAt: result.u.disabledAt },
        after: { disabledAt: result.u.disabledAt ?? now, sessionsEnded: result.sessionsEnded },
      });
      return { ok: true, sessionsEnded: result.sessionsEnded };
    },
  );

  app.post(
    "/api/users/:id/enable",
    { ...ACCESS.admin, schema: { params: Id } },
    async (req, reply) => {
      const u = db.select().from(users).where(eq(users.id, req.params.id)).get();
      if (!u) return reply.code(404).send({ error: "No such user" });
      db.update(users)
        .set({ disabledAt: null, failedLogins: 0, lockedUntil: null })
        .where(eq(users.id, u.id))
        .run();
      audit(req, reply, {
        action: "user.enable",
        entityType: "user",
        entityId: u.id,
        before: { disabledAt: u.disabledAt },
        after: { disabledAt: null },
      });
      return { ok: true };
    },
  );

  app.post(
    "/api/users/:id/reset-link",
    { ...ACCESS.admin, schema: { params: Id } },
    async (req, reply) => {
      const u = db.select().from(users).where(eq(users.id, req.params.id)).get();
      if (!u) return reply.code(404).send({ error: "No such user" });
      if (u.disabledAt) return reply.code(409).send({ error: "Enable the user first" });
      const now = new Date();
      const { token, hash } = newToken();
      const expiresAt = expiresIn(RESET_TTL_HOURS, now);
      const replaced = db.transaction((tx) => {
        // One live link per user: a new link replaces the old one.
        const n = tx
          .update(passwordResets)
          .set({ revokedAt: now.toISOString() })
          .where(
            and(
              eq(passwordResets.userId, u.id),
              isNull(passwordResets.usedAt),
              isNull(passwordResets.revokedAt),
            ),
          )
          .run().changes;
        tx.insert(passwordResets)
          .values({
            tokenHash: hash,
            userId: u.id,
            createdBy: req.user?.id ?? null,
            createdAt: now.toISOString(),
            expiresAt,
          })
          .run();
        return n;
      });
      reply.code(201);
      audit(req, reply, {
        action: "user.reset_link_create",
        entityType: "user",
        entityId: u.id,
        after: { expiresAt, replacedLinks: replaced },
      });
      return { token, expiresAt, username: u.username };
    },
  );

  // ---- admin: invites -----------------------------------------------------------------------

  app.get("/api/invites", { ...ACCESS.admin }, async () => {
    const now = new Date().toISOString();
    const rows = db.$client
      .prepare(
        `SELECT i.id, i.username, i.role, i.created_at AS createdAt, i.expires_at AS expiresAt,
                c.username AS createdBy, (i.expires_at <= ?) AS expired
           FROM invites i LEFT JOIN users c ON c.id = i.created_by
          WHERE i.used_at IS NULL AND i.revoked_at IS NULL
          ORDER BY i.created_at DESC`,
      )
      .all(now) as { expired: number }[];
    return { invites: rows.map((r) => ({ ...r, expired: r.expired === 1 })) };
  });

  app.post(
    "/api/invites",
    { ...ACCESS.admin, schema: { body: z.object({ username: Username, role: Role }) } },
    async (req, reply) => {
      const now = new Date();
      const { token, hash } = newToken();
      const expiresAt = expiresIn(INVITE_TTL_HOURS, now);
      const name = req.body.username;
      const result = db.transaction((tx) => {
        if (usernameTaken(name)) return { error: "A user with this name already exists" };
        const pending = db.$client
          .prepare(
            `SELECT 1 FROM invites WHERE username = ? COLLATE NOCASE
               AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
          )
          .get(name, now.toISOString());
        if (pending) return { error: "There's already a pending invite for this name" };
        const row = tx
          .insert(invites)
          .values({
            tokenHash: hash,
            username: name,
            role: req.body.role,
            createdBy: req.user?.id ?? null,
            createdAt: now.toISOString(),
            expiresAt,
          })
          .returning()
          .get();
        return { row };
      });
      if ("error" in result) {
        reply.code(409);
        audit(req, reply, {
          action: "user.invite_refused",
          entityType: "invite",
          after: { username: name, role: req.body.role, reason: result.error },
        });
        return { error: result.error };
      }
      reply.code(201);
      audit(req, reply, {
        action: "user.invite_create",
        entityType: "invite",
        entityId: result.row.id,
        after: { username: name, role: req.body.role, expiresAt },
      });
      return {
        invite: { id: result.row.id, username: name, role: req.body.role, expiresAt },
        token,
      };
    },
  );

  app.post(
    "/api/invites/:id/revoke",
    { ...ACCESS.admin, schema: { params: Id } },
    async (req, reply) => {
      const i = db.select().from(invites).where(eq(invites.id, req.params.id)).get();
      if (!i) return reply.code(404).send({ error: "No such invite" });
      const now = new Date().toISOString();
      if (!i.usedAt && !i.revokedAt) {
        db.update(invites).set({ revokedAt: now }).where(eq(invites.id, i.id)).run();
      }
      audit(req, reply, {
        action: "user.invite_revoke",
        entityType: "invite",
        entityId: i.id,
        before: { usedAt: i.usedAt, revokedAt: i.revokedAt },
        after: { revokedAt: i.revokedAt ?? (i.usedAt ? null : now) },
      });
      return { ok: true };
    },
  );

  // ---- public: accepting links (rate-limited like login) ------------------------------------

  const findInvite = (token: string) =>
    db
      .select()
      .from(invites)
      .where(eq(invites.tokenHash, tokenHash(token)))
      .get();

  app.post(
    "/api/auth/invite/preview",
    { schema: { body: z.object({ token: Token }) }, config: { access: "public", rateLimit: RATE } },
    async (req, reply) => {
      const i = findInvite(req.body.token);
      const ok = !!i && tokenUsable(i);
      if (!ok) reply.code(404);
      audit(req, reply, {
        action: ok ? "auth.invite_preview" : "auth.invite_preview_failed",
        entityType: "invite",
        entityId: i?.id ?? null,
      });
      if (!ok || !i) return { error: LINK_INVALID };
      return { username: i.username, role: i.role, expiresAt: i.expiresAt };
    },
  );

  app.post(
    "/api/auth/invite/accept",
    {
      schema: { body: z.object({ token: Token, password: Password }) },
      config: { access: "public", rateLimit: RATE },
    },
    async (req, reply) => {
      const hash = await hashPassword(req.body.password);
      const now = new Date();
      const result = db.transaction((tx) => {
        const i = tx
          .select()
          .from(invites)
          .where(eq(invites.tokenHash, tokenHash(req.body.token)))
          .get();
        if (!i || !tokenUsable(i, now)) return { inviteId: i?.id ?? null };
        if (usernameTaken(i.username)) return { inviteId: i.id };
        const u = tx
          .insert(users)
          .values({
            username: i.username,
            passwordHash: hash,
            role: i.role,
            createdAt: now.toISOString(),
          })
          .returning()
          .get();
        tx.update(invites)
          .set({ usedAt: now.toISOString(), usedBy: u.id })
          .where(eq(invites.id, i.id))
          .run();
        return { inviteId: i.id, u };
      });
      if (!result.u) {
        reply.code(404);
        audit(req, reply, {
          action: "auth.invite_accept_failed",
          entityType: "invite",
          entityId: result.inviteId,
        });
        return { error: LINK_INVALID };
      }
      const u = result.u;
      const csrfToken = startSession(req, reply, u.id);
      reply.code(201);
      audit(req, reply, {
        actor: { type: "user", id: u.id, name: u.username, role: u.role },
        action: "user.invite_accept",
        entityType: "user",
        entityId: u.id,
        after: { username: u.username, role: u.role, inviteId: result.inviteId },
      });
      return { user: userView(u), csrfToken };
    },
  );

  const findReset = (token: string) =>
    db
      .select({ r: passwordResets, u: users })
      .from(passwordResets)
      .innerJoin(users, eq(users.id, passwordResets.userId))
      .where(eq(passwordResets.tokenHash, tokenHash(token)))
      .get();

  app.post(
    "/api/auth/reset/preview",
    { schema: { body: z.object({ token: Token }) }, config: { access: "public", rateLimit: RATE } },
    async (req, reply) => {
      const f = findReset(req.body.token);
      const ok = !!f && tokenUsable(f.r) && !f.u.disabledAt;
      if (!ok) reply.code(404);
      audit(req, reply, {
        action: ok ? "auth.reset_preview" : "auth.reset_preview_failed",
        entityType: "user",
        entityId: f?.u.id ?? null,
      });
      if (!ok || !f) return { error: LINK_INVALID };
      return { username: f.u.username, expiresAt: f.r.expiresAt };
    },
  );

  app.post(
    "/api/auth/reset",
    {
      schema: { body: z.object({ token: Token, password: Password }) },
      config: { access: "public", rateLimit: RATE },
    },
    async (req, reply) => {
      const hash = await hashPassword(req.body.password);
      const now = new Date();
      const result = db.transaction((tx) => {
        const f = tx
          .select({ r: passwordResets, u: users })
          .from(passwordResets)
          .innerJoin(users, eq(users.id, passwordResets.userId))
          .where(eq(passwordResets.tokenHash, tokenHash(req.body.token)))
          .get();
        if (!f || !tokenUsable(f.r, now) || f.u.disabledAt) return { userId: f?.u.id ?? null };
        tx.update(users)
          .set({ passwordHash: hash, failedLogins: 0, lockedUntil: null })
          .where(eq(users.id, f.u.id))
          .run();
        tx.update(passwordResets)
          .set({ usedAt: now.toISOString() })
          .where(eq(passwordResets.id, f.r.id))
          .run();
        const ended = tx.delete(sessions).where(eq(sessions.userId, f.u.id)).run().changes;
        return { userId: f.u.id, u: f.u, ended };
      });
      if (!result.u) {
        reply.code(404);
        audit(req, reply, {
          action: "auth.password_reset_failed",
          entityType: "user",
          entityId: result.userId,
        });
        return { error: LINK_INVALID };
      }
      const u = result.u;
      const csrfToken = startSession(req, reply, u.id);
      audit(req, reply, {
        actor: { type: "user", id: u.id, name: u.username, role: u.role },
        action: "auth.password_reset",
        entityType: "user",
        entityId: u.id,
        after: { sessionsEnded: result.ended, lockoutCleared: true },
      });
      return { user: userView(u), csrfToken, sessionsEnded: result.ended };
    },
  );
};
