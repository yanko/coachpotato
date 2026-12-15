import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lte, ne } from "drizzle-orm";
import type { Db } from "../db/index.ts";
import { sessions, users } from "../db/schema.ts";

export const SESSION_COOKIE = "coachpotato_session";
export const CSRF_HEADER = "x-csrf-token";

export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export interface SessionUser {
  id: number;
  username: string;
  role: "admin" | "editor" | "viewer";
  sessionHash: string;
  csrfToken: string;
}

export function createSession(
  db: Db,
  userId: number,
  ttlHours: number,
  meta: { ip?: string; userAgent?: string },
  now = new Date(),
): { token: string; csrfToken: string; expiresAt: Date } {
  const token = randomBytes(32).toString("base64url");
  const csrfToken = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + ttlHours * 3_600_000);
  db.insert(sessions)
    .values({
      idHash: tokenHash(token),
      userId,
      csrfToken,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      lastSeenAt: now.toISOString(),
      ip: meta.ip ?? null,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
    })
    .run();
  return { token, csrfToken, expiresAt };
}

export function lookupSession(db: Db, token: string, now = new Date()): SessionUser | null {
  const idHash = tokenHash(token);
  const row = db
    .select({
      id: users.id,
      username: users.username,
      role: users.role,
      disabledAt: users.disabledAt,
      csrfToken: sessions.csrfToken,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.idHash, idHash), gt(sessions.expiresAt, now.toISOString())))
    .get();
  if (!row || row.disabledAt) return null;
  db.update(sessions)
    .set({ lastSeenAt: now.toISOString() })
    .where(eq(sessions.idHash, idHash))
    .run();
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    csrfToken: row.csrfToken,
    sessionHash: idHash,
  };
}

export function deleteSession(db: Db, sessionHash: string): void {
  db.delete(sessions).where(eq(sessions.idHash, sessionHash)).run();
}

/** Log out every other session of a user (after a password change). */
export function deleteOtherSessions(db: Db, userId: number, keepHash: string): number {
  return db
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), ne(sessions.idHash, keepHash)))
    .run().changes;
}

export function purgeExpiredSessions(db: Db, now = new Date()): number {
  return db.delete(sessions).where(lte(sessions.expiresAt, now.toISOString())).run().changes;
}
