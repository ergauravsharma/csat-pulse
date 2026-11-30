/**
 * First API tests. supertest sends requests to the app in memory, so these
 * run in milliseconds with no server, database or network.
 */
import { describe, expect, it } from "vitest";
import request from "supertest";
import { HealthResponseSchema } from "@csat-pulse/shared";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

// A known config for tests, instead of whatever is in the developer's .env
const config = loadConfig({ NODE_ENV: "test", CORS_ORIGINS: "http://localhost:5173" });
const app = createApp(config);

describe("GET /api/health", () => {
  it("returns ok in the shape the web app expects", async () => {
    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    // Validate against the SHARED schema: if the API drifts, this test fails
    expect(HealthResponseSchema.safeParse(res.body).success).toBe(true);
  });

  it("allows the configured front end (CORS)", async () => {
    const res = await request(app).get("/api/health").set("Origin", "http://localhost:5173");
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
  });

  it("does not allow other origins (CORS)", async () => {
    const res = await request(app).get("/api/health").set("Origin", "https://evil.example");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("unknown routes and bad config", () => {
  it("returns a JSON 404 for unknown /api routes", async () => {
    const res = await request(app).get("/api/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Not found" });
  });

  it("refuses to start with an invalid port", () => {
    expect(() => loadConfig({ API_PORT: "not-a-number" })).toThrow(/API_PORT/);
  });
});
