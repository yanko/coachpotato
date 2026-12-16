/** AUTH-3: one-time invite and password-reset tokens. Only the SHA-256 is stored. */
import { randomBytes } from "node:crypto";
import { tokenHash } from "./sessions.ts";

export const INVITE_TTL_HOURS = 7 * 24;
export const RESET_TTL_HOURS = 24;

/** A fresh token (32 random bytes, base64url) and the hash to store. */
export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: tokenHash(token) };
}

export const expiresIn = (hours: number, now = new Date()) =>
  new Date(now.getTime() + hours * 3_600_000).toISOString();

/** Usable: not used, not revoked, not expired. */
export function tokenUsable(
  row: { usedAt: string | null; revokedAt: string | null; expiresAt: string },
  now = new Date(),
): boolean {
  return !row.usedAt && !row.revokedAt && row.expiresAt > now.toISOString();
}

/** One message for every unusable link, so a probe can't tell expired from wrong. */
export const LINK_INVALID =
  "This link is invalid, already used or expired. Ask an admin for a new one.";
