/**
 * The fix library (M6): every DSAT whose review QA approved becomes a
 * searchable lesson, "this went wrong, this is how we avoid it".
 *
 * Who sees what:
 *   - The library is shared across ALL sites. A fix found in Manila helps Pune.
 *   - So it carries no people: no agent, manager or customer, and no case
 *     link unless that DSAT is inside your own scope (then you may open it).
 *
 * Search, two ways at once (either match counts):
 *   1. Postgres full-text search in English: "refunds" finds "refund",
 *      "charged" finds "charge", and results are ranked by relevance (ts_rank).
 *      A GIN index on the same expression keeps it fast (schema.ts).
 *   2. A plain substring match (ILIKE), because the English stemmer can't
 *      split Japanese text, and for partial words like "renew".
 */
import type { DsatCategory, FixListResponse, FixSearch } from "@csat-pulse/shared";
import { and, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { dsats, surveyResponses } from "../db/schema.js";
import { responsesInScope, type Scope } from "../auth/scope.js";
import { loadCategories, pathTo } from "../dsats/categories.js";

/** The exact expression the GIN index was built on (it must match to be used) */
const searchDocument = sql`to_tsvector('english', coalesce(${dsats.rootCause}, '') || ' ' || coalesce(${dsats.coachingNote}, ''))`;

/** Escape % and _ so a search for "100%" means the text 100%, not "100 then anything" */
const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** A category and everything under it, so picking "Billing" also finds "Billing > Charged twice" */
export function subtreeIds(rootId: number, all: DsatCategory[]): number[] {
  const ids = [rootId];
  for (let i = 0; i < ids.length; i++) {
    for (const c of all) if (c.parentId === ids[i]) ids.push(c.id);
  }
  return ids;
}

// Paging by position: results are ordered by relevance, which has no stable
// "after this row" value. Fine for a library people read a page or two of.
const encodeCursor = (offset: number) => Buffer.from(String(offset)).toString("base64url");
const decodeCursor = (cursor: string) => {
  const n = Number(Buffer.from(cursor, "base64url").toString());
  return Number.isInteger(n) && n >= 0 ? n : null;
};

export class FixSearchError extends Error {}

export async function searchFixes(db: Db, scope: Scope, params: FixSearch): Promise<FixListResponse> {
  const offset = params.cursor ? decodeCursor(params.cursor) : 0;
  if (offset === null) throw new FixSearchError("Invalid cursor");

  const categories = await loadCategories(db);
  const q = params.q?.trim() || null;
  const tsQuery = q ? sql`websearch_to_tsquery('english', ${q})` : null;

  const filters: (SQL | undefined)[] = [
    // Only finished, QA-approved work is a "fix"
    eq(dsats.status, "actioned"),
    eq(dsats.qaStatus, "approved"),
    params.categoryId ? inArray(dsats.categoryId, subtreeIds(params.categoryId, categories)) : undefined,
    params.driver ? eq(dsats.driver, params.driver) : undefined,
    params.product ? eq(surveyResponses.product, params.product) : undefined,
    q ? sql`(${searchDocument} @@ ${tsQuery} or (coalesce(${dsats.rootCause}, '') || ' ' || coalesce(${dsats.coachingNote}, '')) ilike ${likePattern(q)})` : undefined,
  ];
  const where = and(...filters);

  // The case link is only shared when the DSAT is in your scope (scope "all" has no condition)
  const inScope = responsesInScope(scope);
  const ownDsatId = inScope ? sql<number | null>`case when ${inScope} then ${dsats.id} end` : sql<number | null>`${dsats.id}`;
  // Best match first (ts_rank); without a search, newest first
  const order = tsQuery
    ? [desc(sql`ts_rank(${searchDocument}, ${tsQuery})`), desc(dsats.qaAt), desc(dsats.id)]
    : [desc(dsats.qaAt), desc(dsats.id)];

  const rows = await db
    .select({
      id: dsats.id,
      dsatId: ownDsatId,
      categoryId: dsats.categoryId,
      product: surveyResponses.product,
      channel: surveyResponses.channel,
      siteCode: surveyResponses.siteCode,
      controllable: dsats.controllable,
      rootCause: dsats.rootCause,
      coachingNote: dsats.coachingNote,
      approvedAt: dsats.qaAt,
    })
    .from(dsats)
    .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
    .where(where)
    .orderBy(...order)
    .limit(params.limit + 1)
    .offset(offset);

  const [total] = await db
    .select({ n: count() })
    .from(dsats)
    .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
    .where(where);

  const page = rows.slice(0, params.limit);
  return {
    items: page.map((r) => ({
      id: r.id,
      dsatId: r.dsatId === null ? null : Number(r.dsatId),
      categoryPath: r.categoryId ? pathTo(r.categoryId, categories) : [],
      product: r.product,
      channel: r.channel as "chat" | "phone" | "email",
      siteCode: r.siteCode,
      controllable: r.controllable,
      rootCause: r.rootCause ?? "",
      coachingNote: r.coachingNote ?? "",
      approvedAt: (r.approvedAt ?? new Date(0)).toISOString(),
    })),
    total: total?.n ?? 0,
    nextCursor: rows.length > params.limit ? encodeCursor(offset + params.limit) : null,
  };
}
