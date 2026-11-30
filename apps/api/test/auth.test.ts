/**
 * Logins: passwords, sessions, rate limiting, CSRF, demo accounts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { MeResponseSchema } from "@csat-pulse/shared";
import { hashPassword, verifyPassword } from "../src/auth/passwords.js";
import { LoginRateLimiter } from "../src/auth/rate-limit.js";
import { scopeFor } from "../src/auth/scope.js";
import { createSession, SESSION_COOKIE } from "../src/auth/sessions.js";
import { users } from "../src/db/schema.js";
import { ADMIN_EMAIL, createTestWorld, DEMO_PASSWORD, signIn } from "./helpers.js";

describe("passwords", () => {
  it("verifies the right password and rejects a wrong one", async () => {
    const stored = await hashPassword("correct horse battery");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(stored).not.toContain("correct horse"); // never stored in clear
    expect(await verifyPassword("correct horse battery", stored)).toBe(true);
    expect(await verifyPassword("correct horse batterY", stored)).toBe(false);
  });

  it("salts every hash: the same password gives different hashes", async () => {
    expect(await hashPassword("same-password")).not.toBe(await hashPassword("same-password"));
  });

  it("treats a garbled stored hash as a failed login, not a crash", async () => {
    expect(await verifyPassword("anything", "not-a-real-hash")).toBe(false);
  });
});

describe("rate limiter", () => {
  it("blocks after 5 failures in 15 minutes, then lets you try again", () => {
    let now = 0;
    const limiter = new LoginRateLimiter(5, 15 * 60_000, () => now);
    for (let i = 0; i < 5; i++) limiter.recordFailure("a@x.example", "1.1.1.1");

    expect(limiter.retryAfterSeconds("a@x.example", "1.1.1.1")).toBeGreaterThan(0);
    expect(limiter.retryAfterSeconds("A@X.example", "1.1.1.1")).toBeGreaterThan(0); // capitals don't dodge it
    expect(limiter.retryAfterSeconds("a@x.example", "2.2.2.2")).toBe(0); // other address: unaffected

    now += 15 * 60_000 + 1; // the window passes
    expect(limiter.retryAfterSeconds("a@x.example", "1.1.1.1")).toBe(0);
  });
});

describe("scopes", () => {
  it("gives each role the right reach, and nothing when the setup is incomplete", () => {
    expect(scopeFor({ role: "admin", siteCode: null, managerId: null })).toEqual({ kind: "all" });
    expect(scopeFor({ role: "qa", siteCode: "MNL", managerId: null })).toEqual({ kind: "site", siteCode: "MNL" });
    expect(scopeFor({ role: "manager", siteCode: "MNL", managerId: "M-MNL-1" })).toEqual({ kind: "team", siteCode: "MNL", managerId: "M-MNL-1" });
    // Fail closed: a manager with no team, or a site role with no site, sees nothing
    expect(scopeFor({ role: "manager", siteCode: "MNL", managerId: null })).toEqual({ kind: "none" });
    expect(scopeFor({ role: "viewer", siteCode: null, managerId: null })).toEqual({ kind: "none" });
  });
});

describe("login flow", () => {
  let world: Awaited<ReturnType<typeof createTestWorld>>;
  beforeAll(async () => {
    world = await createTestWorld({ surveys: 50 });
    await world.ingestion.runPoll(); // the roster sync creates site + manager demo logins
  });
  afterAll(() => world.close());

  it("signs in, sets a safe cookie, and /me says who you are", async () => {
    const res = await request(world.app).post("/api/auth/login").send({ email: "Admin@Demo.Example", password: DEMO_PASSWORD });
    expect(res.status).toBe(200);
    expect(MeResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.user).not.toHaveProperty("passwordHash");

    const cookie = String(res.headers["set-cookie"]);
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toContain("HttpOnly"); // JavaScript can't read it
    expect(cookie).toContain("SameSite=Lax"); // not sent on other sites' POSTs

    const admin = await signIn(world.app, ADMIN_EMAIL);
    const me = await admin.get("/api/auth/me");
    expect(me.body.user.role).toBe("admin");
    expect(me.body.scopeLabel).toBe("All sites");
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const wrongPassword = await request(world.app).post("/api/auth/login").send({ email: "viewer.lis@demo.example", password: "nope-nope" });
    const unknownEmail = await request(world.app).post("/api/auth/login").send({ email: "nobody@demo.example", password: "nope-nope" });
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual(unknownEmail.body); // can't tell which emails exist
  });

  it("logout ends the session for real (the old cookie stops working)", async () => {
    const agent = await signIn(world.app, "qa.krk@demo.example");
    expect((await agent.get("/api/auth/me")).status).toBe(200);
    expect((await agent.post("/api/auth/logout")).status).toBe(204);
    expect((await agent.get("/api/auth/me")).status).toBe(401);
  });

  it("an expired session doesn't work", async () => {
    const [user] = await world.db.select().from(users).where(eq(users.email, ADMIN_EMAIL));
    const longAgo = new Date(Date.now() - 30 * 24 * 60 * 60_000);
    const { token } = await createSession(world.db, user!.id, 7, longAgo); // expired 23 days ago
    const res = await request(world.app).get("/api/auth/me").set("Cookie", `${SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(401);
  });

  it("disabling a user logs them out immediately and blocks new logins", async () => {
    const agent = await signIn(world.app, "viewer.tyo@demo.example");
    await world.db.update(users).set({ active: false }).where(eq(users.email, "viewer.tyo@demo.example"));

    expect((await agent.get("/api/auth/me")).status).toBe(401);
    const again = await request(world.app).post("/api/auth/login").send({ email: "viewer.tyo@demo.example", password: DEMO_PASSWORD });
    expect(again.status).toBe(401);
  });

  it("locks out after 5 wrong passwords (429 with Retry-After)", async () => {
    const attempt = () => request(world.app).post("/api/auth/login").send({ email: "viewer.pnq@demo.example", password: "guess-guess" });
    for (let i = 0; i < 5; i++) expect((await attempt()).status).toBe(401);
    const sixth = await attempt();
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers["retry-after"])).toBeGreaterThan(0);

    // Even the RIGHT password is refused until the window passes
    const right = await request(world.app).post("/api/auth/login").send({ email: "viewer.pnq@demo.example", password: DEMO_PASSWORD });
    expect(right.status).toBe(429);
  });

  it("blocks POSTs that come from another website (CSRF)", async () => {
    const agent = await signIn(world.app, ADMIN_EMAIL);
    const evil = await agent.post("/api/ingestion/run").set("Origin", "https://evil.example");
    expect(evil.status).toBe(403);
    const ours = await agent.post("/api/auth/logout").set("Origin", "http://localhost:5173");
    expect(ours.status).toBe(204);
  });

  it("creates demo logins for every role once, and lists them", async () => {
    expect(await world.demoUsers.ensure()).toBe(0); // second run adds nobody
    const res = await request(world.app).get("/api/auth/demo-accounts");
    const roles = res.body.accounts.map((a: { role: string }) => a.role);

    // 1 admin + 5 sites x (site admin, QA, viewer) + 10 managers
    expect(res.body.accounts).toHaveLength(1 + 5 * 3 + 10);
    expect(roles.filter((r: string) => r === "manager")).toHaveLength(10);
    expect(res.body.password).toBe(DEMO_PASSWORD);
  });
});
