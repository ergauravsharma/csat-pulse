/**
 * M5 reports. Every number the API's SQL produces is checked against the
 * same number worked out independently in plain JavaScript from the raw
 * rows, for different scopes, grains and filters. Plus the fiscal calendar,
 * the outage spike, and the CSV downloads.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  fiscalPeriodOf,
  fiscalYearRange,
  quarterLabel,
  quarterRange,
  SummarySchema,
  TrendSchema,
  type Metrics,
} from "@csat-pulse/shared";
import { dsats, surveyResponses } from "../src/db/schema.js";
import { ADMIN_EMAIL, createTestWorld, signIn } from "./helpers.js";

let world: Awaited<ReturnType<typeof createTestWorld>>;
type Row = typeof surveyResponses.$inferSelect;
let rows: Row[];

// The whole fake history (generated up to 1 Dec 2026)
const ALL = "from=2026-05-01&to=2026-11-30";

beforeAll(async () => {
  world = await createTestWorld({ surveys: 2000 });
  await world.ingestion.runPoll();
  rows = await world.db.select().from(surveyResponses);
});
afterAll(() => world.close());

/** The truth, computed the slow obvious way from raw rows */
function expected(list: Row[]): Metrics {
  const n = list.length;
  const rate = (k: number) => (n === 0 ? null : k / n);
  return {
    responses: n,
    dsats: list.filter((x) => x.csat <= 2).length,
    csatPct: rate(list.filter((x) => x.csat >= 4).length),
    dsatPct: rate(list.filter((x) => x.csat <= 2).length),
    avgCes: rate(list.reduce((s, x) => s + x.ces, 0)),
    fcrPct: rate(list.filter((x) => x.fcr).length),
  };
}

/** Compare metrics allowing for tiny floating-point differences */
function expectMetrics(actual: Metrics, wanted: Metrics) {
  expect(actual.responses).toBe(wanted.responses);
  expect(actual.dsats).toBe(wanted.dsats);
  for (const k of ["csatPct", "dsatPct", "avgCes", "fcrPct"] as const) {
    if (wanted[k] === null) expect(actual[k]).toBeNull();
    else expect(actual[k]).toBeCloseTo(wanted[k]!, 10);
  }
}

const inDays = (from: string, to: string) => (x: Row) => x.respondedAt >= new Date(`${from}T00:00:00Z`) && x.respondedAt < new Date(new Date(`${to}T00:00:00Z`).getTime() + 86_400_000);
const mnlManager = () => world.dataset.roster.managers.find((m) => m.manager_id === "M-MNL-1")!.email;

describe("fiscal calendar", () => {
  it("April start: Apr-Jun = Q1, named after the year it ends (FY27 = Apr 2026 - Mar 2027)", () => {
    expect(fiscalPeriodOf(new Date("2026-04-01T00:00:00Z"), 4)).toEqual({ fiscalYear: 2027, quarter: 1, month: 1 });
    expect(fiscalPeriodOf(new Date("2026-11-30T23:59:59Z"), 4)).toEqual({ fiscalYear: 2027, quarter: 3, month: 8 });
    expect(fiscalPeriodOf(new Date("2027-03-31T12:00:00Z"), 4)).toEqual({ fiscalYear: 2027, quarter: 4, month: 12 });
    expect(quarterLabel(fiscalPeriodOf(new Date("2026-08-15T00:00:00Z"), 4))).toBe("FY27 Q2");
  });

  it("works for January (calendar) and December starts too", () => {
    expect(fiscalPeriodOf(new Date("2026-02-10T00:00:00Z"), 1)).toEqual({ fiscalYear: 2026, quarter: 1, month: 2 });
    expect(fiscalPeriodOf(new Date("2026-12-05T00:00:00Z"), 12)).toEqual({ fiscalYear: 2027, quarter: 1, month: 1 });
    expect(fiscalPeriodOf(new Date("2026-11-20T00:00:00Z"), 12)).toEqual({ fiscalYear: 2026, quarter: 4, month: 12 });
  });

  it("gives exact quarter and year boundaries", () => {
    const q = quarterRange(new Date("2026-11-30T00:00:00Z"), 4);
    expect([q.start.toISOString(), q.end.toISOString(), q.label]).toEqual(["2026-10-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z", "FY27 Q3"]);
    const y = fiscalYearRange(new Date("2027-02-01T00:00:00Z"), 4);
    expect([y.start.toISOString().slice(0, 10), y.end.toISOString().slice(0, 10)]).toEqual(["2026-04-01", "2027-04-01"]);
  });
});

describe("summary", () => {
  it("matches a plain JavaScript count of the raw rows, for the admin", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const res = await admin.get(`/api/reports/summary?${ALL}`);
    expect(SummarySchema.safeParse(res.body).success).toBe(true);
    expectMetrics(res.body.current, expected(rows));
  });

  it("is scoped: a manager's numbers are exactly their team's rows", async () => {
    const manager = await signIn(world.app, mnlManager());
    const res = await manager.get(`/api/reports/summary?${ALL}`);
    expectMetrics(res.body.current, expected(rows.filter((x) => x.managerId === "M-MNL-1")));
  });

  it("compares with the same-length period just before", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const res = await admin.get("/api/reports/summary?from=2026-10-01&to=2026-10-31&product=DocFlow");
    expect(res.body.previous.from).toBe("2026-08-31");
    expect(res.body.previous.to).toBe("2026-09-30");
    const docflow = rows.filter((x) => x.product === "DocFlow");
    expectMetrics(res.body.current, expected(docflow.filter(inDays("2026-10-01", "2026-10-31"))));
    expectMetrics(res.body.previous, expected(docflow.filter(inDays("2026-08-31", "2026-09-30"))));
  });

  it("returns null rates (not 0%) when there's nothing to measure", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const res = await admin.get("/api/reports/summary?from=2020-01-01&to=2020-01-31");
    expect(res.body.current.responses).toBe(0);
    expect(res.body.current.csatPct).toBeNull();
  });

  it("rejects backwards date ranges", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    expect((await admin.get("/api/reports/summary?from=2026-10-31&to=2026-10-01")).status).toBe(400);
    expect((await admin.get("/api/reports/summary?from=yesterday")).status).toBe(400);
  });
});

describe("trend", () => {
  it("weeks start on Monday, cover every week (no gaps), and add up to the summary", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const trend = TrendSchema.parse((await admin.get(`/api/reports/trend?grain=week&${ALL}`)).body);
    for (const p of trend.points) expect(new Date(`${p.period}T00:00:00Z`).getUTCDay()).toBe(1);
    for (let i = 1; i < trend.points.length; i++) {
      const gap = new Date(trend.points[i]!.period).getTime() - new Date(trend.points[i - 1]!.period).getTime();
      expect(gap).toBe(7 * 86_400_000);
    }
    expect(trend.points.reduce((s, p) => s + p.responses, 0)).toBe(rows.length);
  });

  it("fiscal quarters are exact sums of their months (counts added, never rates averaged)", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const q = TrendSchema.parse((await admin.get(`/api/reports/trend?grain=quarter&${ALL}`)).body);
    expect(q.points.map((p) => p.label)).toEqual(["FY27 Q1", "FY27 Q2", "FY27 Q3"]); // May-Jun, Jul-Sep, Oct-Nov
    const q2 = q.points.find((p) => p.label === "FY27 Q2")!;
    expectMetrics(q2, expected(rows.filter(inDays("2026-07-01", "2026-09-30"))));
  });

  it("shows the CloudVault outage as a clear DSAT spike", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const weeks = (await admin.get(`/api/reports/trend?grain=week&product=CloudVault&${ALL}`)).body.points as Metrics[];
    const rates = weeks.filter((w) => w.responses >= 10).map((w) => w.dsatPct!);
    const sorted = [...rates].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    expect(Math.max(...rates)).toBeGreaterThan(median * 2); // the outage week stands out
  });
});

describe("breakdowns, drivers, workflow", () => {
  it("by site: the admin gets 5 sites that add up to the total; a manager gets only their site", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const sites = (await admin.get(`/api/reports/breakdown?by=site&${ALL}`)).body.rows as (Metrics & { key: string })[];
    expect(sites.map((s) => s.key).sort()).toEqual(["KRK", "LIS", "MNL", "PNQ", "TYO"]);
    expect(sites.reduce((s, x) => s + x.responses, 0)).toBe(rows.length);
    expectMetrics(sites.find((s) => s.key === "PNQ")!, expected(rows.filter((x) => x.siteCode === "PNQ")));

    const manager = await signIn(world.app, mnlManager());
    const own = (await manager.get(`/api/reports/breakdown?by=agent&${ALL}`)).body.rows as { key: string }[];
    const team = new Set(rows.filter((x) => x.managerId === "M-MNL-1").map((x) => x.agentId));
    expect(own.every((a) => team.has(a.key))).toBe(true);
    expect((await manager.get(`/api/reports/breakdown?by=site&${ALL}`)).body.rows.map((s: { key: string }) => s.key)).toEqual(["MNL"]);
  });

  it("agents are listed most DSATs first", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const agents = (await admin.get(`/api/reports/breakdown?by=agent&${ALL}`)).body.rows as Metrics[];
    const counts = agents.map((a) => a.dsats);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect((await admin.get("/api/reports/breakdown?by=planet")).status).toBe(400);
  });

  it("drivers count the managers' categories; withdrawn DSATs are left out", async () => {
    // A manager categorises 3 of their DSATs as billing (the workflow API, as in M4)
    const manager = await signIn(world.app, mnlManager());
    const billing = (await manager.get("/api/dsat-categories")).body.categories.find((c: { code: string }) => c.code === "double_charge");
    const todo = (await manager.get("/api/dsats?tab=todo&limit=3")).body.items as { id: number }[];
    for (const d of todo) {
      const v = (await manager.get(`/api/dsats/${d.id}`)).body.version;
      await manager.patch(`/api/dsats/${d.id}`).send({ version: v, categoryId: billing.id, controllable: false });
    }

    const res = (await manager.get(`/api/reports/drivers?${ALL}`)).body;
    const billingRow = res.rows.find((x: { driver: string }) => x.driver === "billing");
    expect(billingRow.count).toBe(3);
    expect(billingRow.controllablePct).toBe(0);
    const teamDsats = await world.db.select({ status: dsats.status }).from(dsats).innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId)).where(eq(surveyResponses.managerId, "M-MNL-1"));
    expect(res.categorised + res.uncategorised).toBe(teamDsats.filter((d) => d.status !== "withdrawn").length);
  });

  it("workflow counts add up, with a median time-to-submit once work is done", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const before = (await admin.get(`/api/reports/workflow?${ALL}`)).body;
    expect(before.open + before.inProgress + before.waitingQa + before.approved + before.withdrawn).toBe(before.total);
    expect(before.total).toBe(await world.db.$count(dsats));
    expect(before.medianHoursToSubmit).toBeNull(); // nobody has submitted a DSAT yet

    const manager = await signIn(world.app, mnlManager());
    const id = (await manager.get("/api/dsats?tab=todo&limit=1")).body.items[0].id;
    let d = (await manager.get(`/api/dsats/${id}`)).body;
    const cat = (await manager.get("/api/dsat-categories")).body.categories.find((c: { code: string }) => c.code === "outage");
    d = (await manager.patch(`/api/dsats/${id}`).send({ version: d.version, categoryId: cat.id, controllable: false, rootCause: "CloudVault outage that week.", coachingNote: "Nothing for the agent; share outage updates faster." })).body;
    d = (await manager.post(`/api/dsats/${id}/action`).send({ version: d.version })).body;
    const qa = await signIn(world.app, "qa.mnl@demo.example");
    await qa.post(`/api/dsats/${id}/review`).send({ version: d.version, decision: "return", note: "Add the outage ticket number." });

    const after = (await admin.get(`/api/reports/workflow?${ALL}`)).body;
    expect(after.medianHoursToSubmit).not.toBeNull();
    expect(after.qaReturnRate).toBe(1); // the only QA decision so far was a return
  });
});

describe("meta and exports", () => {
  it("meta only offers options inside your scope", async () => {
    const manager = await signIn(world.app, mnlManager());
    const m = (await manager.get("/api/reports/meta")).body;
    expect(m.fiscalYearStartMonth).toBe(4);
    expect(m.sites.map((s: { code: string }) => s.code)).toEqual(["MNL"]);
    expect(m.managers.map((x: { id: string }) => x.id)).toEqual(["M-MNL-1"]);

    const admin = await signIn(world.app, ADMIN_EMAIL);
    const all = (await admin.get("/api/reports/meta")).body;
    expect(all.sites).toHaveLength(5);
    expect(all.managers).toHaveLength(10);
    expect(all.products.length).toBeGreaterThanOrEqual(4);
  });

  it("the responses CSV is a download with one line per survey, scoped like everything else", async () => {
    const manager = await signIn(world.app, mnlManager());
    const res = await manager.get(`/api/reports/export.csv?type=responses&${ALL}`);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="csat-pulse-responses_2026-05-01_to_2026-11-30\.csv"/);
    expect(res.text.startsWith("﻿case_id,")).toBe(true); // BOM: Excel reads Japanese correctly
    const lines = res.text.trim().split("\r\n");
    expect(lines.length - 1).toBe(rows.filter((x) => x.managerId === "M-MNL-1").length);
    expect(lines.slice(1).every((l) => l.includes(",MNL,"))).toBe(true);
  });

  it("the DSAT CSV includes the analysis, readable category path and all", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const res = await admin.get(`/api/reports/export.csv?type=dsats&${ALL}`);
    const lines = res.text.trim().split("\r\n");
    expect(lines[0]).toContain("driver,category,agent_controllable,root_cause,coaching_note");
    expect(lines.length - 1).toBe(await world.db.$count(dsats));
    expect(res.text).toContain("Product issue > Service outage");
    expect((await admin.get("/api/reports/export.csv?type=passwords")).status).toBe(400);
  });

  it("anonymous requests get 401", async () => {
    const { default: request } = await import("supertest");
    expect((await request(world.app).get("/api/reports/summary")).status).toBe(401);
    expect((await request(world.app).get("/api/reports/export.csv?type=responses")).status).toBe(401);
  });
});
