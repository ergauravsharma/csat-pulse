/**
 * /api/dsats: the DSATs this user is allowed to see, and working them.
 * Every query goes through responsesInScope() (M3), so a manager only ever
 * gets their own team's cases.
 *
 *   GET   /api/dsats?tab=todo&sort=oldest&product=&driver=&managerId=&limit=&cursor=
 *   GET   /api/dsats/counts            numbers for the queue's tabs
 *   GET   /api/dsats/:id               detail + timeline + what you may do
 *   PATCH /api/dsats/:id               save a draft  {version, categoryId?, controllable?, rootCause?, coachingNote?}
 *   POST  /api/dsats/:id/action        submit as actioned  {version}
 *   POST  /api/dsats/:id/review        QA decision  {version, decision: approve|return, note?}
 */
import {
  DSAT_DRIVERS,
  DSAT_STATUSES,
  DSAT_TABS,
  ReviewDsatSchema,
  SaveDsatSchema,
  type DsatCounts,
  type DsatListItem,
  type DsatListResponse,
  type DsatTab,
} from "@csat-pulse/shared";
import { and, asc, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { Router, type ErrorRequestHandler } from "express";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { agents, dsats, managers, surveyResponses } from "../db/schema.js";
import { requireAuth } from "../auth/middleware.js";
import { responsesInScope } from "../auth/scope.js";
import { getDetail, review, saveDraft, submitAction, WorkflowError } from "../dsats/workflow.js";

const ListQuerySchema = z.object({
  tab: z.enum(DSAT_TABS).optional(),
  // Comma-separated, e.g. "open,in_review" (kept from M3 for the home card)
  status: z
    .string()
    .transform((s) => s.split(",").filter(Boolean))
    .pipe(z.array(z.enum(DSAT_STATUSES)))
    .optional(),
  product: z.string().max(80).optional(),
  driver: z.enum(DSAT_DRIVERS).optional(),
  managerId: z.string().max(40).optional(), // narrows WITHIN your scope; can't widen it
  sort: z.enum(["newest", "oldest"]).default("newest"),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().optional(),
});

/** Each tab is a fixed filter on status + QA status */
const TAB_FILTERS: Record<DsatTab, SQL> = {
  todo: inArray(dsats.status, ["open", "in_review"]),
  waitingQa: and(eq(dsats.status, "actioned"), eq(dsats.qaStatus, "pending"))!,
  approved: and(eq(dsats.status, "actioned"), eq(dsats.qaStatus, "approved"))!,
  withdrawn: eq(dsats.status, "withdrawn"),
};

/** Cursor = (responded_at, id) of the last item sent + the sort it belongs to */
const encodeCursor = (t: string, id: number, s: string) => Buffer.from(JSON.stringify({ t, id, s })).toString("base64url");
function decodeCursor(cursor: string): { t: string; id: number; s: string } | null {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    return typeof v?.t === "string" && Number.isInteger(v?.id) && typeof v?.s === "string" && !Number.isNaN(Date.parse(v.t)) ? v : null;
  } catch {
    return null;
  }
}

/** The columns every DSAT list item needs, joined from 4 tables */
function selectItems(db: Db) {
  return db
    .select({
      id: dsats.id,
      caseId: dsats.caseId,
      status: dsats.status,
      qaStatus: dsats.qaStatus,
      driver: dsats.driver,
      respondedAt: surveyResponses.respondedAt,
      siteCode: surveyResponses.siteCode,
      managerId: surveyResponses.managerId,
      managerName: managers.name,
      agentId: surveyResponses.agentId,
      agentName: agents.name,
      product: surveyResponses.product,
      channel: surveyResponses.channel,
      csat: surveyResponses.csat,
      comment: surveyResponses.comment,
    })
    .from(dsats)
    .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
    // LEFT joins: a survey whose agent/manager isn't in the roster still shows up
    .leftJoin(agents, eq(surveyResponses.agentId, agents.id))
    .leftJoin(managers, eq(surveyResponses.managerId, managers.id));
}

type ItemRow = Awaited<ReturnType<ReturnType<typeof selectItems>["execute"]>>[number];

const toItem = (r: ItemRow): DsatListItem => ({
  ...r,
  status: r.status as DsatListItem["status"],
  qaStatus: r.qaStatus as DsatListItem["qaStatus"],
  driver: r.driver as DsatListItem["driver"],
  respondedAt: r.respondedAt.toISOString(),
});

const IdSchema = z.coerce.number().int().positive();

export function dsatsRouter(db: Db) {
  const router = Router();
  router.use(requireAuth);

  router.get("/", async (req, res) => {
    const query = ListQuerySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: query.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      return;
    }
    const { tab, status, product, driver, managerId, sort, limit, cursor } = query.data;
    const after = cursor ? decodeCursor(cursor) : null;
    if (cursor && (!after || after.s !== sort)) {
      res.status(400).json({ error: "Invalid cursor" });
      return;
    }

    // Filters shared by the page and the total. Scope ALWAYS comes first.
    const filters: (SQL | undefined)[] = [
      responsesInScope(req.scope!),
      tab ? TAB_FILTERS[tab] : undefined,
      status?.length ? inArray(dsats.status, status) : undefined,
      product ? eq(surveyResponses.product, product) : undefined,
      driver ? eq(dsats.driver, driver) : undefined,
      managerId ? eq(surveyResponses.managerId, managerId) : undefined,
    ];

    // Newest first: next page = OLDER than the last item. Oldest first: NEWER.
    // Comparing (time, id) pairs keeps paging exact when two DSATs share a time.
    const newest = sort === "newest";
    const pageFilter = after
      ? newest
        ? sql`(${surveyResponses.respondedAt}, ${dsats.id}) < (${after.t}::timestamptz, ${after.id})`
        : sql`(${surveyResponses.respondedAt}, ${dsats.id}) > (${after.t}::timestamptz, ${after.id})`
      : undefined;

    const rows = await selectItems(db)
      .where(and(...filters, pageFilter))
      .orderBy(...(newest ? [desc(surveyResponses.respondedAt), desc(dsats.id)] : [asc(surveyResponses.respondedAt), asc(dsats.id)]))
      .limit(limit + 1); // one extra tells us whether there's another page

    const [totalRow] = await db
      .select({ n: count() })
      .from(dsats)
      .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
      .where(and(...filters));

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const body: DsatListResponse = {
      items: page.map(toItem),
      total: totalRow?.n ?? 0,
      nextCursor: rows.length > limit && last ? encodeCursor(last.respondedAt.toISOString(), last.id, sort) : null,
    };
    res.json(body);
  });

  router.get("/counts", async (req, res) => {
    // One query, five counts: Postgres's "count(*) FILTER (WHERE ...)" counts
    // only the rows matching each condition
    const c = (cond: SQL) => sql<number>`(count(*) filter (where ${cond}))::int`;
    const [row] = await db
      .select({
        todo: c(TAB_FILTERS.todo),
        returned: c(and(eq(dsats.status, "in_review"), eq(dsats.qaStatus, "returned"))!),
        waitingQa: c(TAB_FILTERS.waitingQa),
        approved: c(TAB_FILTERS.approved),
        withdrawn: c(TAB_FILTERS.withdrawn),
      })
      .from(dsats)
      .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
      .where(responsesInScope(req.scope!));
    const body: DsatCounts = row ?? { todo: 0, returned: 0, waitingQa: 0, approved: 0, withdrawn: 0 };
    res.json(body);
  });

  router.get("/:id", async (req, res) => {
    const id = IdSchema.safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: "DSAT id must be a number" });
      return;
    }
    // Outside your scope looks exactly like "doesn't exist": 404 (see M3)
    res.json(await getDetail(db, id.data, req.user!, req.scope!));
  });

  router.patch("/:id", async (req, res) => {
    const id = IdSchema.parse(req.params.id);
    const body = SaveDsatSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "Invalid input", details: body.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
      return;
    }
    res.json(await saveDraft(db, id, req.user!, req.scope!, body.data));
  });

  router.post("/:id/action", async (req, res) => {
    const id = IdSchema.parse(req.params.id);
    const body = z.object({ version: z.number().int() }).safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "Send the version you loaded" });
      return;
    }
    res.json(await submitAction(db, id, req.user!, req.scope!, body.data.version));
  });

  router.post("/:id/review", async (req, res) => {
    const id = IdSchema.parse(req.params.id);
    const body = ReviewDsatSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "Invalid input", details: body.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
      return;
    }
    res.json(await review(db, id, req.user!, req.scope!, body.data));
  });

  // Workflow rule broken -> its status (400 / 403 / 404 / 409) and message.
  // A bad :id number -> 400. Anything else goes to the app's error handler.
  const errors: ErrorRequestHandler = (err, _req, res, next) => {
    if (err instanceof WorkflowError) res.status(err.status).json({ error: err.message, details: err.details });
    else if (err instanceof z.ZodError) res.status(400).json({ error: "DSAT id must be a number" });
    else next(err);
  };
  router.use(errors);

  return router;
}
