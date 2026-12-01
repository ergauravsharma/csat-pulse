/**
 * GET /api/health: "is the API up, and can it reach its database?"
 *
 * Used by the web app's status badge, and by the hosting platform's health
 * check after deploy (M8). Answers 503 if the database is down, so a load
 * balancer stops sending traffic to a broken server.
 */
import { Router } from "express";
import type { HealthResponse } from "@csat-pulse/shared";

export const API_VERSION = "0.3.0";

export function healthRouter(pingDatabase: () => Promise<boolean>) {
  const router = Router();

  router.get("/", async (_req, res) => {
    const dbOk = await pingDatabase();
    // Typing the body as HealthResponse means the compiler stops us if this
    // drifts from the shared contract the web app expects
    const body: HealthResponse = {
      status: "ok",
      service: "csat-pulse-api",
      version: API_VERSION,
      uptimeSeconds: Math.round(process.uptime()),
      database: dbOk ? "ok" : "down",
    };
    res.status(dbOk ? 200 : 503).json(body);
  });

  return router;
}
