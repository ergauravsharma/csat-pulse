/**
 * /api/ingestion: see and control the ingestion job.
 *
 *   GET  /api/ingestion/status         totals (in YOUR scope), last success; last run for admins  (signed in)
 *   GET  /api/ingestion/runs?limit=20  recent runs                                                (admin)
 *   POST /api/ingestion/run            poll now                                        (admin)
 *   POST /api/ingestion/backfill       {"from": ISO, "to": ISO}                        (admin)
 *   POST /api/ingestion/csv            CSV file as the request body                    (admin)
 *
 * M2 protected the actions with a shared token; M3 replaces it with the admin role.
 */
import express, { Router, type Response } from "express";
import { z } from "zod";
import type { IngestionRun } from "@csat-pulse/shared";
import { CsvFormatError } from "../ingestion/csv.js";
import { AlreadyRunningError, type IngestionService } from "../ingestion/service.js";
import { requireAuth, requireRole } from "../auth/middleware.js";
import { responsesInScope } from "../auth/scope.js";

const BackfillSchema = z
  .object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) })
  .refine((b) => new Date(b.from) < new Date(b.to), { message: "`from` must be before `to`" });

/** 200 if the run worked; 502 if it failed (almost always the vendor's side) */
function sendRun(res: Response, run: IngestionRun, extra: object = {}) {
  res.status(run.status === "succeeded" ? 200 : 502).json({ run, ...extra });
}

export function ingestionRouter(service: IngestionService) {
  const router = Router();
  const admin = requireRole("admin");

  router.get("/status", requireAuth, async (req, res) => {
    const status = await service.status(responsesInScope(req.scope!));
    // Run details hold company-wide counts ("+5,173 new"), so only admins get them.
    // Everyone else still sees how fresh the data is (lastSuccessAt) and THEIR totals.
    res.json(req.user!.role === "admin" ? status : { ...status, lastRun: null });
  });

  router.get("/runs", admin, async (req, res) => {
    const limit = z.coerce.number().int().min(1).max(100).catch(20).parse(req.query.limit);
    res.json({ runs: await service.listRuns(limit) });
  });

  router.post("/run", admin, async (_req, res) => {
    sendRun(res, await service.runPoll());
  });

  router.post("/backfill", admin, express.json(), async (req, res) => {
    const body = BackfillSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.issues.map((i) => i.message).join("; ") });
      return;
    }
    sendRun(res, await service.runBackfill(new Date(body.data.from), new Date(body.data.to)));
  });

  // The body is the raw CSV text (up to 20 MB, about 100,000 surveys)
  router.post("/csv", admin, express.text({ type: ["text/csv", "text/plain"], limit: "20mb" }), async (req, res) => {
    if (typeof req.body !== "string" || req.body.length === 0) {
      res.status(400).json({ error: "Send the CSV file as the request body with Content-Type: text/csv" });
      return;
    }
    const { run, errors } = await service.importCsv(req.body);
    sendRun(res, run, { errors });
  });

  // "Already running" -> 409 Conflict; a broken CSV -> 400. Anything else goes to the app's error handler.
  router.use((err: unknown, _req: express.Request, res: Response, next: express.NextFunction) => {
    if (err instanceof AlreadyRunningError) res.status(409).json({ error: err.message });
    else if (err instanceof CsvFormatError) res.status(400).json({ error: err.message });
    else next(err);
  });

  return router;
}
