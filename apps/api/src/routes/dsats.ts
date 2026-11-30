/**
 * /api/dsats: the DSATs this user is allowed to see (read-only in M3; M4
 * adds working them). Every query goes through responsesInScope(), so a
 * manager only ever gets their own team's cases.
 *
 *   GET /api/dsats?status=open&limit=25&cursor=...   newest first, paged
 *   GET /api/dsats/:id                                one DSAT (404 if outside your scope)
 */
import { DSAT_STATUSES, type DsatListItem, type DsatListResponse } from "@csat-pulse/shared";
import { and, count, desc, eq, sql, type SQL } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { agents, dsats, managers, surveyResponses } from "../db/schema.js";
import { requireAuth } from "../auth/middleware.js";
import { responsesInScope } from "../auth/scope.js";

const ListQuerySchema = z.object({
  status: z.enum(DSAT_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().optional(),
});

/** Cursor = the (responded_at, id) of the last item on the previous page */
const encodeCursor = (t: string, id: number) => Buffer.from(JSON.stringify({ t, id })).toString("base64url");
function decodeCursor(cursor: string): { t: string; id: number } | null {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    return typeof v?.t === "string" && Number.isInteger(v?.id) && !Number.isNaN(Date.parse(v.t)) ? v : null;
  } catch {
    return null;
  }
}

/** The columns every DSAT item needs, joined from 4 tables */
function selectItems(db: Db) {
  return db
    .select({
      id: dsats.id,
      caseId: dsats.caseId,
      status: dsats.status,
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
  respondedAt: r.respondedAt.toISOString(),
});

export function dsatsRouter(db: Db) {
  const router = Router();
  router.use(requireAuth);

  router.get("/", async (req, res) => {
    const query = ListQuerySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: query.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      return;
    }
    const { status, limit, cursor } = query.data;
    const after = cursor ? decodeCursor(cursor) : null;
    if (cursor && !after) {
      res.status(400).json({ error: "Invalid cursor" });
      return;
    }

    // Filters shared by the page and the total: the user's scope + optional status
    const filters: (SQL | undefined)[] = [responsesInScope(req.scope!), status ? eq(dsats.status, status) : undefined];

    // Newest first. "After the cursor" = older than the last item we sent.
    // Comparing (time, id) pairs keeps paging exact even when two DSATs share a time.
    const pageFilter = after
      ? sql`(${surveyResponses.respondedAt}, ${dsats.id}) < (${after.t}::timestamptz, ${after.id})`
      : undefined;

    const rows = await selectItems(db)
      .where(and(...filters, pageFilter))
      .orderBy(desc(surveyResponses.respondedAt), desc(dsats.id))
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
      nextCursor: rows.length > limit && last ? encodeCursor(last.respondedAt.toISOString(), last.id) : null,
    };
    res.json(body);
  });

  router.get("/:id", async (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: "DSAT id must be a number" });
      return;
    }
    const [row] = await selectItems(db)
      .where(and(eq(dsats.id, id.data), responsesInScope(req.scope!)))
      .limit(1);

    // Outside your scope looks exactly like "doesn't exist": 404, not 403,
    // so nobody can probe which DSAT ids exist at other sites
    if (!row) {
      res.status(404).json({ error: "DSAT not found" });
      return;
    }
    res.json(toItem(row));
  });

  return router;
}
