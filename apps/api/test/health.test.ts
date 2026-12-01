/**
 * Health check, CORS, 404s and config. Uses the shared test world
 * (in-memory database + mock vendor).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { HealthResponseSchema } from "@csat-pulse/shared";
import { loadConfig } from "../src/config.js";
import { createTestWorld } from "./helpers.js";

let world: Awaited<ReturnType<typeof createTestWorld>>;
beforeAll(async () => {
  world = await createTestWorld({ surveys: 10 });
});
afterAll(() => world.close());

describe("GET /api/health", () => {
  it("returns ok in the shape the web app expects, with the database up", async () => {
    const res = await request(world.app).get("/api/health");

    expect(res.status).toBe(200);
    // Validate against the SHARED schema: if the API drifts, this test fails
    expect(HealthResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.database).toBe("ok");
  });

  it("allows the configured front end (CORS)", async () => {
    const res = await request(world.app).get("/api/health").set("Origin", "http://localhost:5173");
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
  });

  it("does not allow other origins (CORS)", async () => {
    const res = await request(world.app).get("/api/health").set("Origin", "https://evil.example");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("unknown routes and config", () => {
  it("returns a JSON 404 for unknown /api routes", async () => {
    const res = await request(world.app).get("/api/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Not found" });
  });

  it("refuses to start with an invalid port", () => {
    expect(() => loadConfig({ API_PORT: "not-a-number" })).toThrow(/API_PORT/);
  });

  it("treats an empty DATABASE_URL as 'use PGlite'", () => {
    expect(loadConfig({ DATABASE_URL: "" }).DATABASE_URL).toBeUndefined();
  });

  it("refuses the dev vendor key in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/VENDOR_API_KEY/);
  });

  it("turns demo logins and secure cookies on/off by environment", () => {
    expect(loadConfig({}).DEMO_USERS).toBe(true);
    expect(loadConfig({}).secureCookies).toBe(false);
    const prod = loadConfig({ NODE_ENV: "production", VENDOR_API_KEY: "a-real-vendor-key" });
    expect(prod.DEMO_USERS).toBe(false); // must be switched on explicitly for a public demo
    expect(prod.secureCookies).toBe(true); // HTTPS-only cookies
    expect(loadConfig({ NODE_ENV: "production", VENDOR_API_KEY: "a-real-vendor-key", DEMO_USERS: "true" }).DEMO_USERS).toBe(true);
  });

  it("reads INGEST_ENABLED=false as off", () => {
    expect(loadConfig({ INGEST_ENABLED: "false" }).INGEST_ENABLED).toBe(false);
  });
});
