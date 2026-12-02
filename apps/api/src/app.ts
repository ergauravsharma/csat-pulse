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
import type { DemoUsers } from "./auth/demo-users.js";
import { checkOrigin, loadUser } from "./auth/middleware.js";
import { LoginRateLimiter } from "./auth/rate-limit.js";
import type { AiService } from "./ai/service.js";
import type { EmailSender } from "./emails/sender.js";
import type { IngestionService } from "./ingestion/service.js";
import { aiRouter } from "./routes/ai.js";
import { authRouter } from "./routes/auth.js";
import { categoriesRouter } from "./routes/categories.js";
import { dsatsRouter } from "./routes/dsats.js";
import { emailsRouter } from "./routes/emails.js";
import { fixesRouter } from "./routes/fixes.js";
import { healthRouter } from "./routes/health.js";
import { ingestionRouter } from "./routes/ingestion.js";
import { reportsRouter } from "./routes/reports.js";

export interface AppDeps {
  database: Database;
  ingestion: IngestionService;
  /** Delivers queued coaching emails (M6) */
  emailSender: EmailSender;
  /** Category suggestions and weekly themes (M7); works with AI off too */
  ai: AiService;
  /** null when DEMO_USERS is off */
  demoUsers: DemoUsers | null;
  /** Tests pass their own, to control time */
  limiter?: LoginRateLimiter;
}

export function createApp(config: Config, deps: AppDeps) {
  const app = express();
  // Behind a hosting platform's proxy (M8), trust it for the real client IP (used by the login rate limit)
  if (config.NODE_ENV === "production") app.set("trust proxy", 1);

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

  // Block state-changing requests sent from other websites (CSRF), then
  // work out who is calling from their session cookie (sets req.user + req.scope)
  app.use("/api", checkOrigin(config.corsOrigins));
  app.use("/api", loadUser(deps.database.db));

  // Every route lives under /api, one router per feature (no 1,800-line route file)
  app.use("/api/health", healthRouter(deps.database.ping));
  app.use(
    "/api/auth",
    authRouter({
      db: deps.database.db,
      limiter: deps.limiter ?? new LoginRateLimiter(),
      sessionDays: config.SESSION_DAYS,
      secureCookies: config.secureCookies,
      demoUsers: deps.demoUsers,
    }),
  );
  app.use("/api/dsats", dsatsRouter(deps.database.db));
  app.use("/api/dsat-categories", categoriesRouter(deps.database.db));
  app.use("/api/reports", reportsRouter(deps.database.db, config.FISCAL_YEAR_START_MONTH));
  app.use("/api/ingestion", ingestionRouter(deps.ingestion));
  app.use("/api/emails", emailsRouter(deps.database.db, deps.emailSender));
  app.use("/api/fixes", fixesRouter(deps.database.db));
  app.use("/api/ai", aiRouter(deps.database.db, deps.ai));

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
