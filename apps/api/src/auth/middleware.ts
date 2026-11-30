/**
 * Express middleware for logins:
 *   loadUser       every request: if the session cookie is valid, set req.user + req.scope
 *   requireAuth    401 if nobody is signed in
 *   requireRole    403 if signed in but the role isn't allowed
 *   checkOrigin    403 for state-changing requests sent from another website
 */
import type { AuthUser, Role } from "@csat-pulse/shared";
import type { RequestHandler } from "express";
import type { Db } from "../db/client.js";
import { scopeFor, type Scope } from "./scope.js";
import { findSessionUser, readCookie, SESSION_COOKIE, type UserRow } from "./sessions.js";

// Teach TypeScript that our requests can carry a user, a scope and a session id
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      scope?: Scope;
      sessionId?: string;
    }
  }
}

/** Database row -> the safe shape we send to the browser (no password hash!) */
export function toAuthUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role as Role,
    siteCode: row.siteCode,
    managerId: row.managerId,
  };
}

export function loadUser(db: Db): RequestHandler {
  return async (req, _res, next) => {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) {
      const found = await findSessionUser(db, token);
      if (found) {
        req.user = toAuthUser(found.user);
        req.scope = scopeFor(req.user);
        req.sessionId = found.sessionId;
      }
    }
    next();
  };
}

export const requireAuth: RequestHandler = (req, res, next) => {
  if (!req.user) {
    res.status(401).json({ error: "Please sign in" });
    return;
  }
  next();
};

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: "Please sign in" });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: "Your role isn't allowed to do this" });
      return;
    }
    next();
  };
}

/**
 * Extra CSRF protection on top of SameSite cookies: a POST/PUT/PATCH/DELETE
 * that says it comes from another website (Origin header) is refused.
 * Requests with no Origin (curl, server-to-server, tests) are allowed: they
 * can't carry a victim's browser cookies anyway.
 */
export function checkOrigin(allowedOrigins: string[]): RequestHandler {
  return (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const origin = req.headers.origin;
    if (!origin) return next();

    // Same host as this API (e.g. through the Vite proxy) or a configured front end
    const host = req.headers.host;
    const sameHost = host !== undefined && (origin === `http://${host}` || origin === `https://${host}`);
    if (sameHost || allowedOrigins.includes(origin)) return next();

    res.status(403).json({ error: "Request from an unknown website was blocked" });
  };
}
