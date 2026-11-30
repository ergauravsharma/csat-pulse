/**
 * End-to-end ingestion tests: real mock vendor -> real HTTP -> real Postgres
 * (PGlite in memory). These prove the promises M2 makes:
 * no duplicates, nothing lost, failures survived, everything logged.
 */
import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { IngestionRunSchema, IngestionStatusSchema } from "@csat-pulse/shared";
import { dsats, surveyResponses } from "../src/db/schema.js";
import { surveysToCsv } from "@csat-pulse/fake-data";
import { ADMIN_EMAIL, createTestWorld, distinctCases, END, signIn } from "./helpers.js";

let world: Awaited<ReturnType<typeof createTestWorld>> | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});

const vendorSurveys = (w: NonNullable<typeof world>) => w.dataset.history.map((g) => g.survey);

describe("poll", () => {
  it("first poll loads every case once, with DSATs routed to the right manager", async () => {
    world = await createTestWorld();
    const run = await world.ingestion.runPoll();

    expect(run.status).toBe("succeeded");
    expect(IngestionRunSchema.safeParse(run).success).toBe(true);
    expect(run.pages).toBeGreaterThan(1); // followed the cursor across pages
    expect(run.fetched).toBe(1000);
    expect(await world.db.$count(surveyResponses)).toBe(distinctCases(vendorSurveys(world)));
    // The DSAT rule: every case whose current survey is a DSAT has an OPEN dsat,
    // and every withdrawn dsat belongs to a case that's now fine
    const dsatCases = await world.db.$count(surveyResponses, eq(surveyResponses.isDsat, true));
    expect(dsatCases).toBeGreaterThan(50);
    expect(await world.db.$count(dsats, eq(dsats.status, "open"))).toBe(dsatCases);
    const withdrawn = await world.db
      .select({ isDsat: surveyResponses.isDsat })
      .from(dsats)
      .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
      .where(eq(dsats.status, "withdrawn"));
    for (const w of withdrawn) expect(w.isDsat).toBe(false);

    // Every DSAT is assigned to the manager of the agent who handled the case
    const sample = await world.db
      .select({ manager: dsats.assignedManagerId, agentManager: surveyResponses.managerId })
      .from(dsats)
      .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
      .limit(50);
    for (const row of sample) expect(row.manager).toBe(row.agentManager);

    // The watermark is the newest survey we saw
    const newest = vendorSurveys(world).map((s) => s.responded_at).sort().at(-1);
    expect(run.highWatermark).toBe(newest);
  });

  it("a second poll with nothing new changes nothing (overlap is harmless)", async () => {
    world = await createTestWorld();
    await world.ingestion.runPoll();
    const before = await world.db.$count(surveyResponses);

    const second = await world.ingestion.runPoll();
    expect(second.status).toBe("succeeded");
    expect(second.inserted).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.fetched).toBeGreaterThan(0); // it DID re-read the overlap window...
    expect(second.unchanged).toBe(second.fetched); // ...and left every row alone
    expect(await world.db.$count(surveyResponses)).toBe(before);
  });

  it("picks up new surveys, including a late arrival inside the overlap", async () => {
    world = await createTestWorld();
    const first = await world.ingestion.runPoll();
    const watermark = new Date(first.highWatermark!);

    const base = vendorSurveys(world)[0]!;
    // One normal new survey, and one that arrives late (timestamped 30 min BEFORE the watermark)
    world.addVendorSurvey({ ...base, survey_id: "S-9000001", case_id: "C-NEW-1", responded_at: new Date(watermark.getTime() + 60_000).toISOString() });
    world.addVendorSurvey({ ...base, survey_id: "S-9000002", case_id: "C-LATE-1", responded_at: new Date(watermark.getTime() - 30 * 60_000).toISOString() });

    const second = await world.ingestion.runPoll();
    expect(second.inserted).toBe(2);
    const ids = (await world.db.select({ id: surveyResponses.caseId }).from(surveyResponses)).map((r) => r.id);
    expect(ids).toContain("C-NEW-1");
    expect(ids).toContain("C-LATE-1");
  });

  it("a good resubmission updates the case and withdraws its open DSAT", async () => {
    world = await createTestWorld();
    await world.ingestion.runPoll();

    const [open] = await world.db.select().from(dsats).where(eq(dsats.status, "open")).limit(1);
    const [original] = await world.db.select().from(surveyResponses).where(eq(surveyResponses.caseId, open!.caseId));
    world.addVendorSurvey({
      survey_id: "S-9100000",
      case_id: original!.caseId,
      responded_at: new Date(END.getTime() + 1000).toISOString(),
      channel: original!.channel as "chat",
      product: original!.product,
      language: original!.language as "en",
      agent_id: original!.agentId,
      scores: { csat: 5, ces: 7, fcr: true },
      comment: "Sorted out after all, thanks",
    });

    const run = await world.ingestion.runPoll();
    expect(run.updated).toBe(1);
    expect(run.withdrawnDsats).toBe(1);

    const [after] = await world.db.select().from(surveyResponses).where(eq(surveyResponses.caseId, original!.caseId));
    expect(after!.csat).toBe(5);
    expect(after!.submissions).toBe((original!.submissions ?? 1) + 1);
    const [dsat] = await world.db.select().from(dsats).where(eq(dsats.caseId, original!.caseId));
    expect(dsat!.status).toBe("withdrawn");
  });

  it("survives a flaky vendor by retrying", async () => {
    // Every 3rd vendor call fails with 503
    let calls = 0;
    world = await createTestWorld({ failureRate: 1, random: () => (++calls % 3 === 0 ? 0 : 1) });
    const run = await world.ingestion.runPoll();

    expect(run.status).toBe("succeeded");
    expect(run.retries).toBeGreaterThan(0);
    expect(await world.db.$count(surveyResponses)).toBe(distinctCases(vendorSurveys(world)));
  });

  it("logs a failed run with the reason, and the next poll recovers everything", async () => {
    world = await createTestWorld({ apiSendsKey: "wrong-key-123" });
    const failed = await world.ingestion.runPoll();
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatch(/VENDOR_API_KEY/);

    world.setApiKey("test-vendor-key"); // someone fixes the key
    const fixed = await world.ingestion.runPoll();
    expect(fixed.status).toBe("succeeded");
    expect(await world.db.$count(surveyResponses)).toBe(distinctCases(vendorSurveys(world)));
  });

  it("marks runs left 'running' by a crash as failed", async () => {
    world = await createTestWorld({ surveys: 10 });
    await world.ingestion.runPoll();
    const { ingestionRuns } = await import("../src/db/schema.js");
    await world.db.update(ingestionRuns).set({ status: "running" });

    expect(await world.ingestion.markInterruptedRuns()).toBe(1);
    const [run] = await world.ingestion.listRuns(1);
    expect(run!.status).toBe("failed");
    expect(run!.error).toMatch(/Interrupted/);
  });
});

describe("backfill and CSV", () => {
  it("backfill reads only the requested window", async () => {
    world = await createTestWorld();
    const from = new Date("2026-10-01T00:00:00Z");
    const to = new Date("2026-10-15T00:00:00Z");
    const run = await world.ingestion.runBackfill(from, to);

    const expected = vendorSurveys(world).filter((s) => s.responded_at >= from.toISOString() && s.responded_at < to.toISOString());
    expect(run.status).toBe("succeeded");
    expect(await world.db.$count(surveyResponses)).toBe(distinctCases(expected));
  });

  it("CSV import loads the same data as the API feed, and re-importing changes nothing", async () => {
    world = await createTestWorld();
    const csv = surveysToCsv(vendorSurveys(world));

    const first = await world.ingestion.importCsv(csv);
    expect(first.run.status).toBe("succeeded");
    expect(first.errors).toEqual([]);
    expect(await world.db.$count(surveyResponses)).toBe(distinctCases(vendorSurveys(world)));

    const again = await world.ingestion.importCsv(csv);
    expect(again.run.inserted).toBe(0);
    expect(again.run.updated).toBe(0);
  });
});

describe("HTTP routes", () => {
  it("status needs a login; actions need the admin role", async () => {
    world = await createTestWorld({ surveys: 50 });

    expect((await request(world.app).get("/api/ingestion/status")).status).toBe(401);
    expect((await request(world.app).post("/api/ingestion/run")).status).toBe(401);

    const admin = await signIn(world.app, ADMIN_EMAIL);
    const run = await admin.post("/api/ingestion/run");
    expect(run.status).toBe(200);
    expect(run.body.run.inserted).toBe(distinctCases(vendorSurveys(world)));

    const status = await admin.get("/api/ingestion/status");
    expect(IngestionStatusSchema.safeParse(status.body).success).toBe(true);
    expect(status.body.totals.responses).toBe(distinctCases(vendorSurveys(world)));
    expect(status.body.lastSuccessAt).not.toBeNull();

    const runs = await admin.get("/api/ingestion/runs?limit=5");
    expect(runs.body.runs).toHaveLength(1);

    // A manager (created by the roster sync) may look, but not run anything
    const managerEmail = world.dataset.roster.managers[0]!.email;
    const manager = await signIn(world.app, managerEmail);
    expect((await manager.get("/api/ingestion/status")).status).toBe(200);
    expect((await manager.post("/api/ingestion/run")).status).toBe(403);
  });

  it("validates backfill dates and CSV uploads", async () => {
    world = await createTestWorld({ surveys: 20 });
    const admin = await signIn(world.app, ADMIN_EMAIL);

    const badRange = await admin.post("/api/ingestion/backfill").send({ from: "2026-10-15T00:00:00Z", to: "2026-10-01T00:00:00Z" });
    expect(badRange.status).toBe(400);

    const badCsv = await admin.post("/api/ingestion/csv").set("Content-Type", "text/csv").send("just,some,columns\n1,2,3\n");
    expect(badCsv.status).toBe(400);
    expect(badCsv.body.error).toMatch(/Missing column/);

    const goodCsv = await admin.post("/api/ingestion/csv").set("Content-Type", "text/csv").send(surveysToCsv(vendorSurveys(world)));
    expect(goodCsv.status).toBe(200);
    expect(goodCsv.body.run.kind).toBe("csv");
  });

  it("answers 409 if a run is already in progress", async () => {
    world = await createTestWorld({ surveys: 500 });
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const first = world.ingestion.runPoll(); // don't wait for it
    const second = await admin.post("/api/ingestion/run");
    expect(second.status).toBe(409);
    await first;
  });
});
