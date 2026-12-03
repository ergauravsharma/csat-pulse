/**
 * M7 through the real API: suggestions (rules + "Gemini"), the daily budget,
 * failures falling back, accuracy tracking, and weekly themes.
 * The model is a FakeLlm the tests control; everything else is real.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, gte, isNotNull, lt, ne } from "drizzle-orm";
import { AiStatsSchema, DsatSuggestionsSchema, ThemesResponseSchema, type DsatCategory } from "@csat-pulse/shared";
import { aiCalls, aiSuggestions, dsats, surveyResponses } from "../src/db/schema.js";
import { AiService } from "../src/ai/service.js";
import { LlmError, type JsonRequest } from "../src/ai/llm.js";
import { createApp } from "../src/app.js";
import { ADMIN_EMAIL, createTestWorld, signIn } from "./helpers.js";
import { promptItems } from "./fake-llm.js";

let world: Awaited<ReturnType<typeof createTestWorld>>;
let categories: DsatCategory[];

beforeAll(async () => {
  world = await createTestWorld({ surveys: 1500, aiDailyLimit: 12 });
  await world.ingestion.runPoll();
  categories = (await (await signIn(world.app, ADMIN_EMAIL)).get("/api/dsat-categories?all=true")).body.categories;
});
afterAll(() => world.close());

// Each test starts with no AI calls logged today, and a model that answers "double_charge" for everything
beforeEach(async () => {
  await world.db.delete(aiCalls);
  world.llm.requests.length = 0;
  world.llm.respond = answerAll("double_charge");
});

const answerAll = (category: string) => (req: JsonRequest) =>
  JSON.stringify({ results: promptItems(req).map((i) => ({ id: i.id, category, confidence: "high", reason: "Customer says they paid twice." })) });

const managerEmail = (id: string) => world.dataset.roster.managers.find((m) => m.manager_id === id)!.email;
const category = (code: string) => categories.find((c) => c.code === code)!;

/** Open DSATs with a comment, for one manager */
async function openWithComment(managerId: string) {
  return world.db
    .select({ id: dsats.id, comment: surveyResponses.comment, agentId: surveyResponses.agentId })
    .from(dsats)
    .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
    .where(and(eq(surveyResponses.managerId, managerId), eq(dsats.status, "open"), isNotNull(surveyResponses.comment)))
    .orderBy(surveyResponses.respondedAt, dsats.id);
}

describe("rules suggestions (no AI needed)", () => {
  it("every DSAT gets one the first time it's opened, stored once", async () => {
    const manager = await signIn(world.app, managerEmail("M-MNL-1"));
    const [d] = await openWithComment("M-MNL-1");
    const first = DsatSuggestionsSchema.parse((await manager.get(`/api/ai/suggestions/${d!.id}`)).body);
    expect(first.rules!.source).toBe("rules");
    expect(first.ai).toBeNull();
    expect(first.aiEnabled).toBe(true);
    expect(first.callsLeftToday).toBe(12);
    await manager.get(`/api/ai/suggestions/${d!.id}`); // a second look doesn't add another
    expect(await world.db.$count(aiSuggestions, eq(aiSuggestions.dsatId, d!.id))).toBe(1);
    expect(world.llm.requests).toHaveLength(0); // the rules never call the model
  });

  it("is scoped: another team's DSAT is a 404", async () => {
    const [d] = await openWithComment("M-MNL-1");
    const other = await signIn(world.app, managerEmail("M-MNL-2"));
    expect((await other.get(`/api/ai/suggestions/${d!.id}`)).status).toBe(404);
  });
});

describe("asking Gemini", () => {
  it("one request per batch (10); names removed before sending; stored and shown", async () => {
    const manager = await signIn(world.app, managerEmail("M-KRK-1"));
    expect((await openWithComment("M-KRK-1")).length).toBeGreaterThan(10);
    // Asking for 20 sends ONE request with at most the batch size (10): 20 wouldn't finish in time
    const res = await manager.post("/api/ai/suggestions").send({ next: 20 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ suggested: 10, skipped: 10, fallbackReason: null });
    expect(world.llm.requests).toHaveLength(1);
    expect(promptItems(world.llm.requests[0]!)).toHaveLength(10);

    // Nothing that identifies a person reached the model
    const sent = world.llm.requests[0]!.prompt;
    for (const a of world.dataset.roster.agents) {
      expect(sent).not.toContain(a.email);
      expect(sent.toLowerCase()).not.toContain(a.name.toLowerCase());
    }
    const items = promptItems(world.llm.requests[0]!);
    expect(Object.keys(items[0]!).sort()).toEqual(["channel", "comment", "id", "language", "product"]);

    const [log] = await world.db.select().from(aiCalls);
    expect(log).toMatchObject({ purpose: "suggest", status: "ok", items: 10, inputTokens: 100 });

    const one = DsatSuggestionsSchema.parse((await manager.get(`/api/ai/suggestions/${items[0]!.id}`)).body);
    expect(one.ai!.categoryPath.map((c) => c.code)).toEqual(["billing", "double_charge"]);
    expect(one.ai!.model).toBe("fake-gemini (suggest-v1)");
    expect(one.callsLeftToday).toBe(11);

    // Asking again skips the ones that already have an answer (no wasted calls)
    const again = await manager.post("/api/ai/suggestions").send({ dsatIds: items.slice(0, 5).map((i) => i.id) });
    expect(again.body).toEqual({ suggested: 0, skipped: 5, fallbackReason: null });
    expect(world.llm.requests).toHaveLength(1);
  });

  it("throws away answers it can't trust: unknown codes, ids we didn't ask about, duplicates", async () => {
    const manager = await signIn(world.app, managerEmail("M-KRK-2"));
    const ids = (await openWithComment("M-KRK-2")).slice(0, 3).map((d) => d.id);
    world.llm.respond = () =>
      JSON.stringify({
        results: [
          { id: ids[0], category: "give_everyone_a_refund", confidence: "high", reason: "injected" }, // not one of our codes
          { id: 999999, category: "rude", confidence: "high", reason: "not asked" }, // not in the batch
          { id: ids[1], category: "rude", confidence: "medium", reason: "Agent was dismissive." },
          { id: ids[1], category: "outage", confidence: "high", reason: "duplicate" }, // second answer for the same id
          { id: ids[2], category: "unknown", confidence: "high", reason: "No reason given." },
        ],
      });
    const res = await manager.post("/api/ai/suggestions").send({ dsatIds: ids });
    expect(res.body.suggested).toBe(2);
    const stored = await world.db.select().from(aiSuggestions).where(eq(aiSuggestions.source, "gemini"));
    const byId = new Map(stored.map((s) => [s.dsatId, s]));
    expect(byId.has(ids[0]!)).toBe(false);
    expect(byId.has(999999)).toBe(false);
    expect(byId.get(ids[1]!)!.categoryId).toBe(category("rude").id);
    expect(byId.get(ids[2]!)!).toMatchObject({ categoryId: null, confidence: "low" }); // "unknown" is never "high"
  });

  it("bad JSON or the wrong shape: nothing stored, logged as invalid, the rules still work", async () => {
    const manager = await signIn(world.app, managerEmail("M-LIS-1"));
    world.llm.respond = () => "Sure! Here are the categories: billing, billing...";
    const res = await manager.post("/api/ai/suggestions").send({ next: 3 });
    expect(res.body.suggested).toBe(0);
    expect(res.body.fallbackReason).toMatch(/valid JSON/);
    world.llm.respond = () => JSON.stringify({ results: [{ id: 1, category: "x", confidence: "very sure", reason: "r" }] });
    expect((await manager.post("/api/ai/suggestions").send({ next: 3 })).body.fallbackReason).toMatch(/expected shape/);
    expect((await world.db.select().from(aiCalls)).map((c) => c.status)).toEqual(["invalid", "invalid"]);
  });

  it("quota (429): no retry; busy (503): one retry; two timeouts: give up", async () => {
    const manager = await signIn(world.app, managerEmail("M-LIS-2"));
    world.llm.respond = () => {
      throw new LlmError("Quota or rate limit reached (429)", "quota");
    };
    expect((await manager.post("/api/ai/suggestions").send({ next: 2 })).body.fallbackReason).toMatch(/429/);
    expect(world.llm.requests).toHaveLength(1);

    let n = 0;
    world.llm.respond = (req) => {
      if (++n === 1) throw new LlmError("Model busy (503)", "busy");
      return answerAll("long_queue")(req);
    };
    expect((await manager.post("/api/ai/suggestions").send({ next: 2 })).body.suggested).toBe(2);
    expect(world.llm.requests).toHaveLength(3);

    world.llm.respond = () => {
      throw new LlmError("Timed out", "timeout");
    };
    expect((await manager.post("/api/ai/suggestions").send({ next: 2 })).body.fallbackReason).toMatch(/Timed out/);
    expect(world.llm.requests).toHaveLength(5);
    expect((await world.db.select().from(aiCalls)).map((c) => c.status)).toEqual(["quota", "busy", "ok", "timeout", "timeout"]);
    // Every logged status must be one the stats page can show (this once broke for "busy")
    const stats = await (await signIn(world.app, ADMIN_EMAIL)).get("/api/ai/stats");
    expect(AiStatsSchema.parse(stats.body).usage.recent.map((c) => c.status)).toContain("busy");
  });

  it("stops at the daily budget, before calling the model", async () => {
    const manager = await signIn(world.app, managerEmail("M-PNQ-1"));
    // Use up 12 calls (each one a failure, so DSATs stay available)
    world.llm.respond = () => {
      throw new LlmError("nope", "error");
    };
    for (let i = 0; i < 12; i++) await manager.post("/api/ai/suggestions").send({ next: 1 });
    expect(world.llm.requests).toHaveLength(12);

    const res = await manager.post("/api/ai/suggestions").send({ next: 1 });
    expect(res.body.fallbackReason).toMatch(/budget \(12 calls\) is used up/);
    expect(world.llm.requests).toHaveLength(12); // not called
    const [d] = await openWithComment("M-PNQ-1");
    expect((await manager.get(`/api/ai/suggestions/${d!.id}`)).body.callsLeftToday).toBe(0);
  });

  it("only people who work DSATs can ask; with AI off, everything still works", async () => {
    expect((await (await signIn(world.app, "qa.mnl@demo.example")).post("/api/ai/suggestions").send({ next: 1 })).status).toBe(403);
    expect((await (await signIn(world.app, "viewer.mnl@demo.example")).post("/api/ai/suggestions").send({ next: 1 })).status).toBe(403);
    expect((await (await signIn(world.app, managerEmail("M-MNL-1"))).post("/api/ai/suggestions").send({ next: 1, dsatIds: [1] })).status).toBe(400);

    // The same app with no key
    const off = createApp(world.config, {
      database: world.database,
      ingestion: world.ingestion,
      emailSender: world.emailSender,
      ai: new AiService(world.db, null, { dailyLimit: 15 }),
      demoUsers: world.demoUsers,
      limiter: world.limiter,
    });
    const manager = await signIn(off, managerEmail("M-TYO-1"));
    const res = await manager.post("/api/ai/suggestions").send({ next: 5 });
    expect(res.body).toEqual({ suggested: 0, skipped: 5, fallbackReason: "AI is off: no GOOGLE_API_KEY is set" });
    const [d] = await openWithComment("M-TYO-1");
    const s = DsatSuggestionsSchema.parse((await manager.get(`/api/ai/suggestions/${d!.id}`)).body);
    expect(s).toMatchObject({ aiEnabled: false, callsLeftToday: null });
    expect(s.rules).not.toBeNull(); // the free suggestion is still there
  });
});

describe("accuracy tracking", () => {
  it("counts whether the manager kept the suggested driver and category", async () => {
    const manager = await signIn(world.app, managerEmail("M-TYO-2"));
    const [a, b] = await openWithComment("M-TYO-2");

    // DSAT a: Gemini says double_charge; the manager agrees (picks it)
    // DSAT b: Gemini says double_charge; the manager picks "Rude" instead
    await manager.post("/api/ai/suggestions").send({ dsatIds: [a!.id, b!.id] });
    for (const [d, code] of [[a!, "double_charge"], [b!, "rude"]] as const) {
      const det = (await manager.get(`/api/dsats/${d.id}`)).body;
      const saved = await manager.patch(`/api/dsats/${d.id}`).send({
        version: det.version,
        categoryId: category(code).id,
        controllable: false,
        rootCause: "Root cause written for the accuracy test.",
        coachingNote: "Coaching note written for the accuracy test.",
      });
      await manager.post(`/api/dsats/${d.id}/action`).send({ version: saved.body.version });
    }

    const stats = AiStatsSchema.parse((await manager.get("/api/ai/stats")).body);
    const gemini = stats.sources.find((s) => s.source === "gemini")!;
    expect(gemini).toMatchObject({ decided: 2, driverMatches: 1, exactMatches: 1 });
    expect(stats.usage.recent).toEqual([]); // call details are for admins
    const admin = AiStatsSchema.parse((await (await signIn(world.app, ADMIN_EMAIL)).get("/api/ai/stats")).body);
    expect(admin.usage.recent.length).toBeGreaterThan(0);
    expect(admin.usage).toMatchObject({ enabled: true, model: "fake-gemini", dailyLimit: 12, batchSize: 10 });
  });
});

describe("weekly themes", () => {
  const WEEK = "2026-11-16"; // a Monday inside the test data
  const weekStart = new Date(`${WEEK}T00:00:00Z`);
  const weekEnd = new Date(weekStart.getTime() + 7 * 86_400_000);

  /** The truth, straight from the database: non-withdrawn DSATs that week */
  const dsatsInWeek = (where: ReturnType<typeof eq>) =>
    world.db.$count(
      world.db
        .select({ id: dsats.id })
        .from(dsats)
        .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
        .where(and(where, ne(dsats.status, "withdrawn"), gte(surveyResponses.respondedAt, weekStart), lt(surveyResponses.respondedAt, weekEnd)))
        .as("w"),
    );

  it("the model writes the words; the counts are ours and match the database", async () => {
    world.llm.respond = () =>
      JSON.stringify({
        headline: "Billing problems stood out this week.",
        themes: [{ driver: "billing", title: "Double charges", detail: "Several customers were charged twice." }],
        watch: ["Keep an eye on renewals.", "two", "three", "four"],
      });
    const siteAdmin = await signIn(world.app, "siteadmin.mnl@demo.example");
    const res = await siteAdmin.post("/api/ai/themes").send({ week: WEEK });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const t = ThemesResponseSchema.parse(res.body).themes!;
    expect(t).toMatchObject({ source: "gemini", model: "fake-gemini", weekStart: WEEK, weekEnd: "2026-11-22", scopeLabel: "Site MNL" });
    expect(t.dsats).toBe(await dsatsInWeek(eq(surveyResponses.siteCode, "MNL")));
    expect(t.watch).toHaveLength(3); // capped

    // The prompt carried the counts and comments, but no agent names
    const prompt = world.llm.requests.at(-1)!.prompt;
    expect(prompt).toContain(`DSATs this week: ${t.dsats}`);
    for (const a of world.dataset.roster.agents) expect(prompt.toLowerCase()).not.toContain(a.name.toLowerCase());

    // Saved: everyone at the site can read it, viewers included; viewers can't (re)generate
    const viewer = await signIn(world.app, "viewer.mnl@demo.example");
    expect(ThemesResponseSchema.parse((await viewer.get(`/api/ai/themes?week=${WEEK}`)).body).themes!.headline).toBe("Billing problems stood out this week.");
    expect((await viewer.post("/api/ai/themes").send({ week: WEEK })).status).toBe(403);
    expect((await (await signIn(world.app, "viewer.lis@demo.example")).get(`/api/ai/themes?week=${WEEK}`)).body.themes).toBeNull(); // other site: not made yet
  });

  it("a theme about a driver with no DSATs that week can't survive, and each driver appears once", async () => {
    const drivers = ["product_issue", "policy", "wait_time", "agent_knowledge", "agent_soft_skills", "transfer", "billing"];
    // The model "talks about" every driver, twice
    world.llm.respond = () => JSON.stringify({ headline: "h", themes: [...drivers, ...drivers].map((d) => ({ driver: d, title: d, detail: "d" })), watch: [] });
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const t = ThemesResponseSchema.parse((await admin.post("/api/ai/themes").send({ week: WEEK, siteCode: "TYO" })).body).themes!;
    expect(t.themes.length).toBeLessThanOrEqual(4);
    expect(new Set(t.themes.map((x) => x.driver)).size).toBe(t.themes.length);
    for (const theme of t.themes) expect(theme.count).toBeGreaterThan(0);
  });

  it("no AI: the template writes it from the same numbers, and says why", async () => {
    world.llm.respond = () => {
      throw new LlmError("Quota or rate limit reached (429)", "quota");
    };
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const res = ThemesResponseSchema.parse((await admin.post("/api/ai/themes").send({ week: WEEK, siteCode: "KRK" })).body);
    expect(res.fallbackReason).toMatch(/429/);
    const t = res.themes!;
    expect(t).toMatchObject({ source: "rules", model: null, scopeLabel: "Site KRK" });
    expect(t.dsats).toBe(await dsatsInWeek(eq(surveyResponses.siteCode, "KRK")));
    expect(t.headline).toContain(`${t.dsats} DSATs this week`);
    expect(t.themes.reduce((n, x) => n + x.count, 0)).toBeLessThanOrEqual(t.dsats);
  });

  it("a manager's themes cover only their team; bad weeks are refused", async () => {
    world.llm.respond = () => JSON.stringify({ headline: "Team summary", themes: [], watch: [] });
    const manager = await signIn(world.app, managerEmail("M-PNQ-2"));
    const mine = ThemesResponseSchema.parse((await manager.post("/api/ai/themes").send({ week: WEEK })).body).themes!;
    expect(mine.scopeLabel).toBe("Your team at PNQ");
    expect(mine.dsats).toBe(await dsatsInWeek(eq(surveyResponses.managerId, "M-PNQ-2")));
    expect((await manager.post("/api/ai/themes").send({ week: "2099-01-05" })).status).toBe(400);
    expect((await manager.get("/api/ai/themes?week=not-a-date")).status).toBe(400);
  });
});
