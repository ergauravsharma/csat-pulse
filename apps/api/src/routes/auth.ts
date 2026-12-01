/**
 * /api/auth: signing in and out.
 *
 *   POST /api/auth/login          {email, password} -> sets the session cookie
 *   POST /api/auth/logout         ends this session
 *   GET  /api/auth/me             who am I, and what can I see?
 *   GET  /api/auth/demo-accounts  demo logins for the login page (only if DEMO_USERS is on)
 */
import { LoginRequestSchema, type MeResponse } from "@csat-pulse/shared";
import { Router } from "express";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { users } from "../db/schema.js";
import type { DemoUsers } from "../auth/demo-users.js";
import { requireAuth, toAuthUser } from "../auth/middleware.js";
import { getDummyHash, verifyPassword } from "../auth/passwords.js";
import type { LoginRateLimiter } from "../auth/rate-limit.js";
import { describeScope, scopeFor } from "../auth/scope.js";
import { clearSessionCookie, createSession, deleteSession, setSessionCookie } from "../auth/sessions.js";

export interface AuthRouterDeps {
  db: Db;
  limiter: LoginRateLimiter;
  sessionDays: number;
  secureCookies: boolean;
  demoUsers: DemoUsers | null;
}

// One message for every failure, so it can't be used to find out which emails exist
const INVALID = "Invalid email or password";

export function authRouter({ db, limiter, sessionDays, secureCookies, demoUsers }: AuthRouterDeps) {
  const router = Router();

  router.post("/login", async (req, res) => {
    const body = LoginRequestSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "Enter your email and password" });
      return;
    }
    const email = body.data.email.toLowerCase();
    const ip = req.ip ?? "unknown";

    // Too many recent failures for this email from this address: make them wait
    const wait = limiter.retryAfterSeconds(email, ip);
    if (wait > 0) {
      res.setHeader("Retry-After", String(wait));
      res.status(429).json({ error: `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} min.` });
      return;
    }

    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    // Always run one password check, even for an unknown email, so both cases take the same time
    const ok = await verifyPassword(body.data.password, user?.passwordHash ?? (await getDummyHash()));

    if (!user || !ok || !user.active) {
      limiter.recordFailure(email, ip);
      res.status(401).json({ error: INVALID });
      return;
    }

    limiter.recordSuccess(email, ip);
    const { token, expiresAt } = await createSession(db, user.id, sessionDays);
    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    setSessionCookie(res, token, expiresAt, secureCookies);

    const authUser = toAuthUser(user);
    const me: MeResponse = { user: authUser, scopeLabel: describeScope(scopeFor(authUser)) };
    res.json(me);
  });

  router.post("/logout", async (req, res) => {
    if (req.sessionId) await deleteSession(db, req.sessionId);
    clearSessionCookie(res, secureCookies);
    res.status(204).end();
  });

  router.get("/me", requireAuth, (req, res) => {
    const body: MeResponse = { user: req.user!, scopeLabel: describeScope(req.scope!) };
    res.json(body);
  });

  router.get("/demo-accounts", async (_req, res) => {
    if (!demoUsers) {
      res.status(404).json({ error: "Demo accounts are switched off" });
      return;
    }
    res.json(await demoUsers.list());
  });

  return router;
}
