/**
 * Server-side sessions in an httpOnly cookie.
 *
 * Why not a JWT (the original plan)? A JWT stays valid until it expires,
 * even after logout or after an admin disables the user, unless you build a
 * block-list, which is a session table anyway. A session row in the
 * database can be deleted, and the user is out on their very next request.
 *
 * The cookie:
 *   httpOnly        JavaScript can't read it, so an XSS bug can't steal it
 *   SameSite=Lax    the browser won't send it on POSTs from other websites (CSRF)
 *   Secure          only sent over HTTPS (in production)
 */
import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { and, eq, gt, lt } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { sessions, users } from "../db/schema.js";

export const SESSION_COOKIE = "csat_session";
const DAY_MS = 24 * 60 * 60 * 1000;

/** sha256 of the token: what we store, so the database alone can't log anyone in */
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export type UserRow = typeof users.$inferSelect;

/** Start a session: returns the raw token for the cookie (only time it exists in clear). */
export async function createSession(db: Db, userId: number, days: number, now = new Date()): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url"); // 256 random bits: unguessable
  const expiresAt = new Date(now.getTime() + days * DAY_MS);
  await db.insert(sessions).values({ id: hashToken(token), userId, expiresAt, createdAt: now, lastSeenAt: now });
  return { token, expiresAt };
}

/** The user behind a token, if the session exists, hasn't expired, and the user is active. */
export async function findSessionUser(db: Db, token: string, now = new Date()): Promise<{ user: UserRow; sessionId: string } | null> {
  const id = hashToken(token);
  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, now), eq(users.active, true)))
    .limit(1);
  if (!row) return null;

  // Remember when it was last used (useful for "active sessions" and clean-up)
  await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, id));
  return { user: row.user, sessionId: id };
}

export async function deleteSession(db: Db, sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

/** Remove expired sessions (called now and then, so the table doesn't grow forever). */
export async function deleteExpiredSessions(db: Db, now = new Date()): Promise<number> {
  const removed = await db.delete(sessions).where(lt(sessions.expiresAt, now)).returning({ id: sessions.id });
  return removed.length;
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

export function setSessionCookie(res: Response, token: string, expiresAt: Date, secure: boolean): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    expires: expiresAt,
  });
}

export function clearSessionCookie(res: Response, secure: boolean): void {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: "lax", secure, path: "/" });
}

/** Read one cookie from the Cookie header ("a=1; csat_session=xyz; b=2"). */
export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}
