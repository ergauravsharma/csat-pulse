/**
 * Builds the Express app WITHOUT starting a server.
 *
 * Keeping "create the app" separate from "listen on a port" (server.ts)
 * means tests can send requests to the app in memory with supertest,
 * with no real port and no leftover process.
 */
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import type { Config } from "./config.js";
import { healthRouter } from "./routes/health.js";

export function createApp(config: Config) {
  const app = express();

  // Security headers (no-sniff, frame protection, etc.) with sensible defaults
  app.use(helmet());
  // Parse JSON request bodies; cap the size so a huge upload can't exhaust memory
  app.use(express.json({ limit: "1mb" }));

  // CORS: only the front-end origins listed in CORS_ORIGINS may call the API.
  // (v2 had a whitelist written but then allowed every origin by mistake.)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && config.corsOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Vary", "Origin");
    }
    next();
  });

  // Every route lives under /api, one router per feature (no 1,800-line route file)
  app.use("/api/health", healthRouter);

  // Unknown /api routes get a JSON 404 instead of Express's HTML page
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Last stop for any error thrown in a route: log it, hide details from the client
  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(errorHandler);

  return app;
}
