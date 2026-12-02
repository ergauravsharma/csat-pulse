/**
 * /api/reports: dashboards and downloads, always limited to your scope (M3).
 *
 *   GET /api/reports/meta                          filter options (products, sites, managers, date span)
 *   GET /api/reports/summary?from&to&...           KPIs + the same-length period before
 *   GET /api/reports/trend?grain=week|month|quarter
 *   GET /api/reports/breakdown?by=site|manager|agent|product|channel
 *   GET /api/reports/drivers                       DSATs by root-cause driver
 *   GET /api/reports/workflow                      the DSAT work funnel
 *   GET /api/reports/export.csv?type=responses|dsats
 *
 * Shared filters: from, to (YYYY-MM-DD, both included; default the last 90
 * days), product, channel, siteCode, managerId. Filters only NARROW your scope.
 */
import { BREAKDOWN_DIMENSIONS, REPORT_GRAINS, ReportFiltersSchema, toCsv } from "@csat-pulse/shared";
import { asc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Router, type ErrorRequestHandler, type Request } from "express";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { agents, dsats, managers, surveyResponses as r, users } from "../db/schema.js";
import { requireAuth } from "../auth/middleware.js";
import { loadCategories, pathTo } from "../dsats/categories.js";
import { breakdown, drivers, meta, ReportError, resolveRange, summary, surveyFilter, trend, workflow } from "../reports/queries.js";

/** The biggest download we'll build in memory (a 90-day export is a few thousand rows) */
const MAX_EXPORT_ROWS = 100_000;

function filtersOf(req: Request) {
  const parsed = ReportFiltersSchema.safeParse(req.query);
  if (!parsed.success) throw new ReportError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return parsed.data;
}

const actionedBy = alias(users, "actioned_by");
const qaBy = alias(users, "qa_by");

export function reportsRouter(db: Db, fiscalStart: number) {
  const router = Router();
  router.use(requireAuth);

  router.get("/meta", async (req, res) => {
    res.json(await meta(db, req.scope!, fiscalStart));
  });

  router.get("/summary", async (req, res) => {
    res.json(await summary(db, req.scope!, filtersOf(req)));
  });

  router.get("/trend", async (req, res) => {
    const grain = z.enum(REPORT_GRAINS).catch("week").parse(req.query.grain);
    res.json(await trend(db, req.scope!, filtersOf(req), grain, fiscalStart));
  });

  router.get("/breakdown", async (req, res) => {
    const by = z.enum(BREAKDOWN_DIMENSIONS).safeParse(req.query.by);
    if (!by.success) throw new ReportError(`by must be one of: ${BREAKDOWN_DIMENSIONS.join(", ")}`);
    res.json(await breakdown(db, req.scope!, filtersOf(req), by.data));
  });

  router.get("/drivers", async (req, res) => {
    res.json(await drivers(db, req.scope!, filtersOf(req)));
  });

  router.get("/workflow", async (req, res) => {
    res.json(await workflow(db, req.scope!, filtersOf(req)));
  });

  router.get("/export.csv", async (req, res) => {
    const type = z.enum(["responses", "dsats"]).safeParse(req.query.type);
    if (!type.success) throw new ReportError("type must be responses or dsats");
    const f = filtersOf(req);
    const range = resolveRange(f);
    const where = surveyFilter(req.scope!, range, f); // the SAME scope as every screen

    let csv: string;
    if (type.data === "responses") {
      const rows = await db
        .select({ r, agentName: agents.name, managerName: managers.name })
        .from(r)
        .leftJoin(agents, eq(r.agentId, agents.id))
        .leftJoin(managers, eq(r.managerId, managers.id))
        .where(where)
        .orderBy(asc(r.respondedAt))
        .limit(MAX_EXPORT_ROWS);
      csv = toCsv(
        ["case_id", "survey_id", "responded_at", "site", "manager", "agent_id", "agent", "product", "channel", "language", "csat", "ces", "fcr", "is_dsat", "surveys_for_case", "comment"],
        rows.map(({ r: x, agentName, managerName }) => [
          x.caseId, x.surveyId, x.respondedAt.toISOString(), x.siteCode, managerName, x.agentId, agentName, x.product, x.channel,
          x.language, x.csat, x.ces, x.fcr, x.isDsat, x.submissions, x.comment,
        ]),
      );
    } else {
      const categories = await loadCategories(db);
      const rows = await db
        .select({ d: dsats, x: r, agentName: agents.name, managerName: managers.name, actionedByName: actionedBy.name, qaByName: qaBy.name })
        .from(dsats)
        .innerJoin(r, eq(dsats.caseId, r.caseId))
        .leftJoin(agents, eq(r.agentId, agents.id))
        .leftJoin(managers, eq(r.managerId, managers.id))
        .leftJoin(actionedBy, eq(dsats.actionedById, actionedBy.id))
        .leftJoin(qaBy, eq(dsats.qaById, qaBy.id))
        .where(where)
        .orderBy(asc(r.respondedAt))
        .limit(MAX_EXPORT_ROWS);
      csv = toCsv(
        [
          "dsat_id", "case_id", "status", "qa_status", "responded_at", "site", "manager", "agent", "product", "channel", "csat", "comment",
          "driver", "category", "agent_controllable", "root_cause", "coaching_note", "submitted_by", "submitted_at", "qa_by", "qa_at", "qa_note",
        ],
        rows.map(({ d, x, agentName, managerName, actionedByName, qaByName }) => [
          d.id, d.caseId, d.status, d.qaStatus, x.respondedAt.toISOString(), x.siteCode, managerName, agentName ?? x.agentId, x.product, x.channel,
          x.csat, x.comment, d.driver,
          d.categoryId ? pathTo(d.categoryId, categories).map((c) => c.labelEn).join(" > ") : null,
          d.controllable, d.rootCause, d.coachingNote, actionedByName, d.actionedAt?.toISOString(), qaByName, d.qaAt?.toISOString(), d.qaNote,
        ]),
      );
    }

    // "attachment" makes the browser download it instead of showing it
    const name = `csat-pulse-${type.data}_${range.fromDay}_to_${range.toDay}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.send(csv);
  });

  const errors: ErrorRequestHandler = (err, _req, res, next) => {
    if (err instanceof ReportError) res.status(400).json({ error: err.message });
    else next(err);
  };
  router.use(errors);

  return router;
}
