/**
 * GET /api/health: "is the API up?"
 *
 * Used by the web app's status badge now, and by the hosting platform's
 * health check after deploy (M8). In M1 it will also report whether the
 * database is reachable.
 */
import { Router } from "express";
import type { HealthResponse } from "@csat-pulse/shared";

export const API_VERSION = "0.1.0";

export const healthRouter = Router();

healthRouter.get("/", (_req, res) => {
  // Typing the body as HealthResponse means the compiler stops us if this
  // drifts from the shared contract the web app expects
  const body: HealthResponse = {
    status: "ok",
    service: "csat-pulse-api",
    version: API_VERSION,
    uptimeSeconds: Math.round(process.uptime()),
  };
  res.json(body);
});
