/**
 * The mock survey vendor's HTTP API. It behaves like a real third-party
 * survey API, quirks included, so M2's ingestion job is built for the
 * real world:
 *
 *   GET  /health                 no key needed
 *   GET  /v1/roster              sites, managers, agents
 *   GET  /v1/responses           ?since=<ISO time>&limit=<1-500>&cursor=<from last page>
 *   POST /admin/burst?count=20   add surveys "now" (for demos)
 *
 * Every /v1 and /admin call needs "Authorization: Bearer <VENDOR_API_KEY>".
 * With VENDOR_FAILURE_RATE > 0, some calls fail with 503 on purpose.
 */
import { timingSafeEqual } from "node:crypto";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { z } from "zod";
import type { VendorResponsesPage, VendorRoster } from "@csat-pulse/shared";
import type { SurveyFactory } from "@csat-pulse/fake-data";
import { decodeCursor, encodeCursor, type ResponseStore } from "./store.js";

export const MAX_PAGE_SIZE = 500;

export interface VendorAppDeps {
  store: ResponseStore;
  roster: VendorRoster;
  factory: SurveyFactory;
  apiKey: string;
  failureRate: number;
  /** Random source for simulated failures (tests pass a fake one) */
  random?: () => number;
  /** Clock for the burst endpoint (tests pass a fixed time) */
  now?: () => Date;
}

/** Query parameters for GET /v1/responses. Strings arrive from the URL, so coerce. */
const ResponsesQuerySchema = z.object({
  // offset: true accepts "+05:30" as well as "Z"
  since: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(100),
  cursor: z.string().optional(),
});

/** Compare secrets in constant time, so response timing can't leak the key. */
function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createVendorApp(deps: VendorAppDeps) {
  const random = deps.random ?? Math.random;
  const now = deps.now ?? (() => new Date());
  const app = express();
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "csat-pulse-mock-vendor", responses: deps.store.size });
  });

  // --- Middleware for every protected route --------------------------------

  const requireKey: RequestHandler = (req, res, next) => {
    const header = req.headers.authorization ?? "";
    const key = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    if (!sameSecret(key, deps.apiKey)) {
      res.status(401).json({ error: "Missing or invalid API key" });
      return;
    }
    next();
  };

  // Flaky on purpose: real vendor APIs fail sometimes, and the ingestion
  // job must retry instead of crashing (like Gemini's 503s on Day 27)
  const maybeFail: RequestHandler = (_req, res, next) => {
    if (deps.failureRate > 0 && random() < deps.failureRate) {
      res.setHeader("Retry-After", "2");
      res.status(503).json({ error: "Service temporarily unavailable" });
      return;
    }
    next();
  };

  app.use("/v1", requireKey, maybeFail);
  app.use("/admin", requireKey);

  // --- Routes ----------------------------------------------------------------

  app.get("/v1/roster", (_req, res) => {
    res.json(deps.roster);
  });

  app.get("/v1/responses", (req, res) => {
    const query = ResponsesQuerySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: "Invalid query", details: query.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
      return;
    }
    const { since, limit, cursor } = query.data;

    const after = cursor ? decodeCursor(cursor) : undefined;
    if (cursor && !after) {
      res.status(400).json({ error: "Invalid cursor" });
      return;
    }

    // Normalise the time: "2026-11-30T05:30:00+05:30" and "2026-11-30T00:00:00Z"
    // both become "2026-11-30T00:00:00.000Z", the same format the store uses
    const sinceUtc = since ? new Date(since).toISOString() : undefined;

    const page = deps.store.page({ since: sinceUtc, after: after ?? undefined, limit });
    const body: VendorResponsesPage = {
      data: page.data,
      next_cursor: page.next ? encodeCursor(page.next) : null,
    };
    res.json(body);
  });

  app.post("/admin/burst", (req, res) => {
    const count = z.coerce.number().int().min(1).max(500).catch(20).parse(req.query.count);
    const created = [];
    for (let i = 0; i < count; i++) {
      const { survey } = deps.factory.make(now());
      deps.store.add(survey);
      created.push(survey.survey_id);
    }
    res.status(201).json({ added: created.length, survey_ids: created });
  });

  // JSON 404 for anything else
  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(errorHandler);

  return app;
}
