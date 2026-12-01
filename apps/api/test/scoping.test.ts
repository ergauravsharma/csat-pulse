/**
 * THE M3 PROMISE: a manager at site A can never see site B's data.
 * Tested through the real HTTP API with real logins and real data.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { and, count, eq, ne } from "drizzle-orm";
import { DsatListResponseSchema, type DsatListItem } from "@csat-pulse/shared";
import { dsats, surveyResponses } from "../src/db/schema.js";
import { ADMIN_EMAIL, createTestWorld, signIn } from "./helpers.js";

let world: Awaited<ReturnType<typeof createTestWorld>>;
beforeAll(async () => {
  world = await createTestWorld({ surveys: 1500 });
  await world.ingestion.runPoll();
});
afterAll(() => world.close());

type Agent = Awaited<ReturnType<typeof signIn>>;

/** Follow nextCursor to the end; returns every DSAT this user can see */
async function allDsats(agent: Agent, query = ""): Promise<{ items: DsatListItem[]; total: number }> {
  const items: DsatListItem[] = [];
  let cursor: string | null = null;
  let total = 0;
  do {
    const res = await agent.get(`/api/dsats?limit=40${query}${cursor ? `&cursor=${cursor}` : ""}`);
    expect(res.status).toBe(200);
    const page = DsatListResponseSchema.parse(res.body);
    items.push(...page.items);
    total = page.total;
    cursor = page.nextCursor;
  } while (cursor);
  return { items, total };
}

/** DSAT count straight from the database, for a site or a team */
async function dbCount(siteCode?: string, managerId?: string) {
  const [row] = await world.db
    .select({ n: count() })
    .from(dsats)
    .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
    .where(
      and(
        siteCode ? eq(surveyResponses.siteCode, siteCode) : undefined,
        managerId ? eq(surveyResponses.managerId, managerId) : undefined,
      ),
    );
  return row!.n;
}

const mnlManager = () => world.dataset.roster.managers.find((m) => m.manager_id === "M-MNL-1")!;

describe("who sees which DSATs", () => {
  it("a manager sees ONLY their own team's DSATs, at their own site", async () => {
    const manager = await signIn(world.app, mnlManager().email);
    const { items, total } = await allDsats(manager);

    expect(items.length).toBeGreaterThan(0);
    for (const d of items) {
      expect(d.siteCode).toBe("MNL");
      expect(d.managerId).toBe("M-MNL-1");
    }
    expect(total).toBe(items.length);
    expect(total).toBe(await dbCount("MNL", "M-MNL-1"));
  });

  it("a site admin sees their whole site (both managers), and nothing else", async () => {
    const siteAdmin = await signIn(world.app, "siteadmin.mnl@demo.example");
    const { items } = await allDsats(siteAdmin);

    expect(new Set(items.map((d) => d.siteCode))).toEqual(new Set(["MNL"]));
    expect(new Set(items.map((d) => d.managerId))).toEqual(new Set(["M-MNL-1", "M-MNL-2"]));
    expect(items.length).toBe(await dbCount("MNL"));
  });

  it("viewers and QA are limited to their own site too", async () => {
    for (const [email, site] of [["viewer.lis@demo.example", "LIS"], ["qa.tyo@demo.example", "TYO"]] as const) {
      const agent = await signIn(world.app, email);
      const { items } = await allDsats(agent);
      expect(items.every((d) => d.siteCode === site)).toBe(true);
      expect(items.length).toBe(await dbCount(site));
    }
  });

  it("the admin sees every site", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const { items } = await allDsats(admin);
    expect(new Set(items.map((d) => d.siteCode)).size).toBe(5);
    expect(items.length).toBe(await dbCount());
  });

  it("can't be tricked with URL parameters", async () => {
    const manager = await signIn(world.app, mnlManager().email);
    // Unknown parameters are ignored: scope comes from the login, never the URL
    const { items } = await allDsats(manager, "&siteCode=LIS&managerId=M-LIS-1&scope=all");
    expect(items.every((d) => d.managerId === "M-MNL-1")).toBe(true);
  });

  it("opening another site's DSAT by id answers 404, as if it didn't exist", async () => {
    const [other] = await world.db
      .select({ id: dsats.id })
      .from(dsats)
      .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
      .where(ne(surveyResponses.siteCode, "MNL"))
      .limit(1);
    const manager = await signIn(world.app, mnlManager().email);
    expect((await manager.get(`/api/dsats/${other!.id}`)).status).toBe(404);

    const { items } = await allDsats(manager);
    const own = await manager.get(`/api/dsats/${items[0]!.id}`);
    expect(own.status).toBe(200);
    expect(own.body.managerId).toBe("M-MNL-1");
  });

  it("anonymous requests get 401", async () => {
    expect((await request(world.app).get("/api/dsats")).status).toBe(401);
    expect((await request(world.app).get("/api/dsats/1")).status).toBe(401);
  });
});

describe("paging and totals", () => {
  it("pages newest first with no repeats, and the status filter works", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const { items, total } = await allDsats(admin, "&status=open");

    expect(new Set(items.map((d) => d.id)).size).toBe(items.length); // no repeats
    expect(items.length).toBe(total);
    expect(items.every((d) => d.status === "open")).toBe(true);
    const times = items.map((d) => d.respondedAt);
    expect(times).toEqual([...times].sort().reverse()); // newest first
  });

  it("ingestion totals are scoped too: the five site admins add up to the admin", async () => {
    const adminTotals = (await (await signIn(world.app, ADMIN_EMAIL)).get("/api/ingestion/status")).body.totals;

    let sumResponses = 0;
    let sumDsats = 0;
    for (const site of ["mnl", "krk", "lis", "tyo", "pnq"]) {
      const totals = (await (await signIn(world.app, `siteadmin.${site}@demo.example`)).get("/api/ingestion/status")).body.totals;
      expect(totals.responses).toBeLessThan(adminTotals.responses);
      sumResponses += totals.responses;
      sumDsats += totals.dsats;
    }
    expect(sumResponses).toBe(adminTotals.responses);
    expect(sumDsats).toBe(adminTotals.dsats);
  });

  it("run history (company-wide counts) is admin-only", async () => {
    const manager = await signIn(world.app, mnlManager().email);
    expect((await manager.get("/api/ingestion/runs")).status).toBe(403);
    const status = (await manager.get("/api/ingestion/status")).body;
    expect(status.lastRun).toBeNull(); // no "+5,000 new" for non-admins
    expect(status.lastSuccessAt).not.toBeNull(); // but they still see how fresh the data is

    const admin = await signIn(world.app, ADMIN_EMAIL);
    expect((await admin.get("/api/ingestion/status")).body.lastRun).not.toBeNull();
  });

  it("rejects a tampered cursor", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    expect((await admin.get("/api/dsats?cursor=garbage")).status).toBe(400);
  });
});
