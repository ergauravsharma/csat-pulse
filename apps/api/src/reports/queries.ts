/**
 * Report queries (M5). Every one is scoped (M3) and runs its aggregation IN
 * THE DATABASE (GROUP BY), returning one row per group, not thousands of
 * surveys to loop over in JavaScript. (v2 pulled rows into Node and counted them.)
 *
 * The database returns ADDITIVE parts only: counts and sums. Percentages are
 * worked out at the very end (toMetrics). That's what makes rolling weeks up
 * into fiscal quarters exact: you can add counts, but you can't average averages.
 */
import {
  DSAT_DRIVERS,
  fiscalPeriodOf,
  isoDay,
  quarterLabel,
  quarterStart,
  type Breakdown,
  type BreakdownDimension,
  type Drivers,
  type DsatDriver,
  type Metrics,
  type ReportFilters,
  type ReportGrain,
  type ReportMeta,
  type Summary,
  type Trend,
  type WorkflowStats,
} from "@csat-pulse/shared";
import { and, asc, eq, gte, inArray, lt, ne, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { agents, dsatEvents, dsats, managers, sites, surveyResponses as r } from "../db/schema.js";
import { responsesInScope, type Scope } from "../auth/scope.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DAYS = 90;
const MAX_DAYS = 3 * 366;

export class ReportError extends Error {}

// ---------------------------------------------------------------------------
// Date range + filters
// ---------------------------------------------------------------------------

export interface Range {
  from: Date; // first instant included (00:00 UTC of the first day)
  toExclusive: Date; // 00:00 UTC of the day AFTER the last day
  fromDay: string;
  toDay: string;
}

/** Turn ?from=&to= (days, both included) into exact UTC instants. Default: the last 90 days. */
export function resolveRange(filters: ReportFilters, now = new Date()): Range {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const last = filters.to ? new Date(`${filters.to}T00:00:00Z`) : today;
  const first = filters.from ? new Date(`${filters.from}T00:00:00Z`) : new Date(last.getTime() - (DEFAULT_DAYS - 1) * DAY_MS);
  if (Number.isNaN(first.getTime()) || Number.isNaN(last.getTime())) throw new ReportError("Invalid date");
  if (first > last) throw new ReportError("`from` must be on or before `to`");
  if ((last.getTime() - first.getTime()) / DAY_MS > MAX_DAYS) throw new ReportError("Pick a range of 3 years or less");
  return { from: first, toExclusive: new Date(last.getTime() + DAY_MS), fromDay: isoDay(first), toDay: isoDay(last) };
}

/** Scope FIRST, then the date range and any optional filters (which can only narrow it) */
function surveyFilter(scope: Scope, range: Range, f: ReportFilters): SQL | undefined {
  return and(
    responsesInScope(scope),
    gte(r.respondedAt, range.from),
    lt(r.respondedAt, range.toExclusive),
    f.product ? eq(r.product, f.product) : undefined,
    f.channel ? eq(r.channel, f.channel) : undefined,
    f.siteCode ? eq(r.siteCode, f.siteCode) : undefined,
    f.managerId ? eq(r.managerId, f.managerId) : undefined,
  );
}

// ---------------------------------------------------------------------------
// The additive parts, and turning them into rates
// ---------------------------------------------------------------------------

/** Five numbers per group. count(*) FILTER (WHERE ...) counts only matching rows. */
const parts = {
  n: sql<number>`count(*)::int`,
  good: sql<number>`(count(*) filter (where ${r.csat} >= 4))::int`,
  dsat: sql<number>`(count(*) filter (where ${r.csat} <= 2))::int`,
  cesSum: sql<number>`coalesce(sum(${r.ces}), 0)::int`,
  fcr: sql<number>`(count(*) filter (where ${r.fcr}))::int`,
};
type Parts = { n: number; good: number; dsat: number; cesSum: number; fcr: number };

const ZERO: Parts = { n: 0, good: 0, dsat: 0, cesSum: 0, fcr: 0 };

function addParts(a: Parts, b: Parts): Parts {
  return { n: a.n + b.n, good: a.good + b.good, dsat: a.dsat + b.dsat, cesSum: a.cesSum + b.cesSum, fcr: a.fcr + b.fcr };
}

/** Rates from counts. No surveys -> null, not a misleading 0%. */
export function toMetrics(p: Parts): Metrics {
  const rate = (x: number) => (p.n === 0 ? null : x / p.n);
  return {
    responses: p.n,
    dsats: p.dsat,
    csatPct: rate(p.good),
    dsatPct: rate(p.dsat),
    avgCes: rate(p.cesSum),
    fcrPct: rate(p.fcr),
  };
}

// ---------------------------------------------------------------------------
// Summary: this period vs the same-length period before it
// ---------------------------------------------------------------------------

export async function summary(db: Db, scope: Scope, f: ReportFilters, now?: Date): Promise<Summary> {
  const range = resolveRange(f, now);
  const length = range.toExclusive.getTime() - range.from.getTime();
  const prev: Range = {
    from: new Date(range.from.getTime() - length),
    toExclusive: range.from,
    fromDay: isoDay(new Date(range.from.getTime() - length)),
    toDay: isoDay(new Date(range.from.getTime() - DAY_MS)),
  };
  const [[cur], [before]] = await Promise.all([
    db.select(parts).from(r).where(surveyFilter(scope, range, f)),
    db.select(parts).from(r).where(surveyFilter(scope, prev, f)),
  ]);
  return {
    from: range.fromDay,
    to: range.toDay,
    current: toMetrics(cur ?? ZERO),
    previous: { ...toMetrics(before ?? ZERO), from: prev.fromDay, to: prev.toDay },
  };
}

// ---------------------------------------------------------------------------
// Trend over time
// ---------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayLabel = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;

export async function trend(db: Db, scope: Scope, f: ReportFilters, grain: ReportGrain, fiscalStart: number, now?: Date): Promise<Trend> {
  const range = resolveRange(f, now);
  // Quarters are built from months (fiscal quarters don't line up with SQL's calendar quarters)
  const sqlGrain = grain === "week" ? "week" : "month";
  // "at time zone 'UTC'" makes the bucket the same whatever the database server's own time zone is
  const bucket = sql<string>`to_char(date_trunc(${sql.raw(`'${sqlGrain}'`)}, ${r.respondedAt} at time zone 'UTC'), 'YYYY-MM-DD')`;

  const rows = await db
    .select({ period: bucket, ...parts })
    .from(r)
    .where(surveyFilter(scope, range, f))
    .groupBy(bucket)
    .orderBy(bucket);
  const byPeriod = new Map(rows.map((row) => [row.period, row as Parts]));

  // Every period in the range, including empty ones (so a chart shows a gap, not a false straight line)
  const periods: string[] = [];
  const first = new Date(`${rows[0]?.period ?? isoDay(range.from)}T00:00:00Z`);
  const start =
    sqlGrain === "week"
      ? new Date(range.from.getTime() - ((range.from.getUTCDay() + 6) % 7) * DAY_MS) // back to Monday, like date_trunc('week')
      : new Date(Date.UTC(range.from.getUTCFullYear(), range.from.getUTCMonth(), 1));
  for (let d = start < first ? start : first; d < range.toExclusive; ) {
    periods.push(isoDay(d));
    d = sqlGrain === "week" ? new Date(d.getTime() + 7 * DAY_MS) : new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  }

  if (grain !== "quarter") {
    return {
      grain,
      points: periods.map((period) => {
        const d = new Date(`${period}T00:00:00Z`);
        const label = grain === "week" ? `Week of ${dayLabel(d)}` : `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
        return { period, label, ...toMetrics(byPeriod.get(period) ?? ZERO) };
      }),
    };
  }

  // Roll months up into fiscal quarters by ADDING their parts
  const quarters = new Map<string, { label: string; parts: Parts }>();
  for (const period of periods) {
    const p = fiscalPeriodOf(new Date(`${period}T00:00:00Z`), fiscalStart);
    const key = isoDay(quarterStart(p.fiscalYear, p.quarter, fiscalStart));
    const q = quarters.get(key) ?? { label: quarterLabel(p), parts: ZERO };
    quarters.set(key, { label: q.label, parts: addParts(q.parts, byPeriod.get(period) ?? ZERO) });
  }
  return {
    grain,
    points: [...quarters.entries()].map(([period, q]) => ({ period, label: q.label, ...toMetrics(q.parts) })),
  };
}

// ---------------------------------------------------------------------------
// Breakdown by site / manager / agent / product / channel
// ---------------------------------------------------------------------------

export async function breakdown(db: Db, scope: Scope, f: ReportFilters, by: BreakdownDimension, now?: Date): Promise<Breakdown> {
  const range = resolveRange(f, now);
  const where = surveyFilter(scope, range, f);

  // One GROUP BY per dimension; names come from a LEFT JOIN so unknown codes still show
  let rows: (Parts & { key: string | null; label: string | null })[];
  switch (by) {
    case "site":
      rows = await db
        .select({ key: r.siteCode, label: sites.name, ...parts })
        .from(r)
        .leftJoin(sites, eq(r.siteCode, sites.code))
        .where(where)
        .groupBy(r.siteCode, sites.name);
      break;
    case "manager":
      rows = await db
        .select({ key: r.managerId, label: managers.name, ...parts })
        .from(r)
        .leftJoin(managers, eq(r.managerId, managers.id))
        .where(where)
        .groupBy(r.managerId, managers.name);
      break;
    case "agent":
      rows = await db
        .select({ key: r.agentId, label: agents.name, ...parts })
        .from(r)
        .leftJoin(agents, eq(r.agentId, agents.id))
        .where(where)
        .groupBy(r.agentId, agents.name);
      break;
    case "product":
      rows = await db.select({ key: r.product, label: r.product, ...parts }).from(r).where(where).groupBy(r.product);
      break;
    case "channel":
      rows = await db.select({ key: r.channel, label: r.channel, ...parts }).from(r).where(where).groupBy(r.channel);
      break;
  }

  return {
    by,
    rows: rows
      .map((row) => ({ key: row.key ?? "unknown", label: row.label ?? row.key ?? "Unknown", ...toMetrics(row) }))
      // Most DSATs first: that's where a manager should look
      .sort((a, b) => b.dsats - a.dsats || b.responses - a.responses),
  };
}

// ---------------------------------------------------------------------------
// DSAT drivers (from the managers' M4 analysis)
// ---------------------------------------------------------------------------

export async function drivers(db: Db, scope: Scope, f: ReportFilters, now?: Date): Promise<Drivers> {
  const range = resolveRange(f, now);
  const where = and(surveyFilter(scope, range, f), ne(dsats.status, "withdrawn"));

  const rows = await db
    .select({
      driver: dsats.driver,
      count: sql<number>`count(*)::int`,
      judged: sql<number>`(count(*) filter (where ${dsats.controllable} is not null))::int`,
      controllable: sql<number>`(count(*) filter (where ${dsats.controllable}))::int`,
    })
    .from(dsats)
    .innerJoin(r, eq(dsats.caseId, r.caseId))
    .where(where)
    .groupBy(dsats.driver);

  const uncategorised = rows.find((x) => x.driver === null)?.count ?? 0;
  const known = rows.filter((x) => x.driver !== null && (DSAT_DRIVERS as readonly string[]).includes(x.driver));
  return {
    categorised: known.reduce((s, x) => s + x.count, 0),
    uncategorised,
    rows: known
      .map((x) => ({ driver: x.driver as DsatDriver, count: x.count, controllablePct: x.judged ? x.controllable / x.judged : null }))
      .sort((a, b) => b.count - a.count),
  };
}

// ---------------------------------------------------------------------------
// Workflow: how the DSAT work is going
// ---------------------------------------------------------------------------

export async function workflow(db: Db, scope: Scope, f: ReportFilters, now?: Date): Promise<WorkflowStats> {
  const range = resolveRange(f, now);
  const where = surveyFilter(scope, range, f);
  const c = (cond: SQL) => sql<number>`(count(*) filter (where ${cond}))::int`;

  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      open: c(eq(dsats.status, "open")),
      inProgress: c(eq(dsats.status, "in_review")),
      waitingQa: c(and(eq(dsats.status, "actioned"), eq(dsats.qaStatus, "pending"))!),
      approved: c(and(eq(dsats.status, "actioned"), eq(dsats.qaStatus, "approved"))!),
      withdrawn: c(eq(dsats.status, "withdrawn")),
      // The middle value of "hours from created to submitted": not skewed by a few very old DSATs, unlike an average
      medianHoursToSubmit: sql<number | null>`percentile_cont(0.5) within group (order by extract(epoch from (${dsats.actionedAt} - ${dsats.createdAt})) / 3600)`,
    })
    .from(dsats)
    .innerJoin(r, eq(dsats.caseId, r.caseId))
    .where(where);

  // QA decisions on these DSATs: what share were "send back"?
  const [qa] = await db
    .select({
      returned: c(eq(dsatEvents.action, "qa_returned")),
      decided: sql<number>`count(*)::int`,
    })
    .from(dsatEvents)
    .innerJoin(dsats, eq(dsatEvents.dsatId, dsats.id))
    .innerJoin(r, eq(dsats.caseId, r.caseId))
    .where(and(where, inArray(dsatEvents.action, ["qa_returned", "qa_approved"])));

  const median = row?.medianHoursToSubmit;
  return {
    total: row?.total ?? 0,
    open: row?.open ?? 0,
    inProgress: row?.inProgress ?? 0,
    waitingQa: row?.waitingQa ?? 0,
    approved: row?.approved ?? 0,
    withdrawn: row?.withdrawn ?? 0,
    medianHoursToSubmit: median === null || median === undefined ? null : Number(median),
    qaReturnRate: qa && qa.decided > 0 ? qa.returned / qa.decided : null,
  };
}

// ---------------------------------------------------------------------------
// Meta: options for the filter bar, within your scope
// ---------------------------------------------------------------------------

export async function meta(db: Db, scope: Scope, fiscalStart: number): Promise<ReportMeta> {
  const inScope = responsesInScope(scope);
  const [span] = await db
    .select({
      first: sql<string | null>`to_char(min(${r.respondedAt}) at time zone 'UTC', 'YYYY-MM-DD')`,
      last: sql<string | null>`to_char(max(${r.respondedAt}) at time zone 'UTC', 'YYYY-MM-DD')`,
    })
    .from(r)
    .where(inScope);
  const products = await db.selectDistinct({ v: r.product }).from(r).where(inScope).orderBy(asc(r.product));
  const channels = await db.selectDistinct({ v: r.channel }).from(r).where(inScope).orderBy(asc(r.channel));

  // Sites and managers you could filter to: never more than your scope
  const siteWhere = scope.kind === "all" ? undefined : scope.kind === "none" ? sql`false` : eq(sites.code, scope.siteCode);
  const managerWhere =
    scope.kind === "all" ? undefined : scope.kind === "none" ? sql`false` : scope.kind === "team" ? eq(managers.id, scope.managerId) : eq(managers.siteCode, scope.siteCode);

  const siteRows = await db.select({ code: sites.code, name: sites.name }).from(sites).where(siteWhere).orderBy(asc(sites.code));
  const managerRows = await db
    .select({ id: managers.id, name: managers.name, siteCode: managers.siteCode })
    .from(managers)
    .where(managerWhere)
    .orderBy(asc(managers.siteCode), asc(managers.name));

  return {
    fiscalYearStartMonth: fiscalStart,
    firstDay: span?.first ?? null,
    lastDay: span?.last ?? null,
    products: products.map((p) => p.v),
    channels: channels.map((c) => c.v) as ReportMeta["channels"],
    sites: siteRows,
    managers: managerRows,
  };
}

export { surveyFilter };
