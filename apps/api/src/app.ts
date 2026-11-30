/**
 * Builds the Express app WITHOUT starting a server.
 *
 * Keeping "create the app" separate from "listen on a port" (server.ts)
 * means tests can send requests to the app in memory with supertest,
 * with no real port and no leftover process.
 *
 * Dependencies (database, ingestion service) are passed IN rather than
 * created here, so tests can hand in an in-memory database and a fake vendor.
 */
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import type { Config } from "./config.js";
import type { Database } from "./db/client.js";
import type { IngestionService } from "./ingestion/service.js";
import { healthRouter } from "./routes/health.js";
import { ingestionRouter } from "./routes/ingestion.js";

export interface AppDeps {
  database: Database;
  ingestion: IngestionService;
}

export function createApp(config: Config, deps: AppDeps) {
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
  app.use("/api/health", healthRouter(deps.database.ping));
  app.use("/api/ingestion", ingestionRouter(deps.ingestion, config.INGEST_ADMIN_TOKEN));

  // Unknown /api routes get a JSON 404 instead of Express's HTML page
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Last stop for any error thrown in a route
  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    // Errors Express itself raises with a 4xx status (bad JSON, body too large) are the client's
    const status = typeof err?.status === "number" && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 500 ? "Internal server error" : err.message });
  };
  app.use(errorHandler);

  return app;
}
