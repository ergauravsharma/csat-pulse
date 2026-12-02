/**
 * M4: working DSATs. The full manager -> QA flow, who may do what, safe
 * saving (optimistic locking), the queue's tabs, and the category tree.
 * Everything goes through the real HTTP API with real logins.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { DSAT_DRIVERS, DsatDetailSchema, type DsatCategory, type DsatDetail } from "@csat-pulse/shared";
import { dsats, surveyResponses } from "../src/db/schema.js";
import { ensureDefaultCategories } from "../src/dsats/categories.js";
import { ADMIN_EMAIL, createTestWorld, END, signIn } from "./helpers.js";

let world: Awaited<ReturnType<typeof createTestWorld>>;
let categories: DsatCategory[];
type Agent = Awaited<ReturnType<typeof signIn>>;

beforeAll(async () => {
  world = await createTestWorld({ surveys: 1500 });
  await world.ingestion.runPoll();
  const admin = await signIn(world.app, ADMIN_EMAIL);
  categories = (await admin.get("/api/dsat-categories?all=true")).body.categories;
});
afterAll(() => world.close());

const managerEmail = (id: string) => world.dataset.roster.managers.find((m) => m.manager_id === id)!.email;
const category = (code: string) => categories.find((c) => c.code === code)!;

/** An open DSAT belonging to a given manager's team (a different one each call) */
const used = new Set<number>();
async function openDsatOf(managerId: string): Promise<number> {
  const rows = await world.db
    .select({ id: dsats.id })
    .from(dsats)
    .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
    .where(and(eq(surveyResponses.managerId, managerId), eq(dsats.status, "open")));
  const free = rows.find((r) => !used.has(r.id))!;
  used.add(free.id);
  return free.id;
}

const detail = async (agent: Agent, id: number): Promise<DsatDetail> => DsatDetailSchema.parse((await agent.get(`/api/dsats/${id}`)).body);

/** Fill in everything a submit needs */
async function fillIn(agent: Agent, id: number) {
  const d = await detail(agent, id);
  const res = await agent.patch(`/api/dsats/${id}`).send({
    version: d.version,
    categoryId: category("double_charge").id,
    controllable: false,
    rootCause: "Billing system charged the renewal twice after a retry.",
    coachingNote: "Agent handled it well; escalate double charges to billing on first contact.",
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return DsatDetailSchema.parse(res.body);
}

describe("the full flow: manager works it, QA approves", () => {
  it("open -> in_review -> actioned -> approved, with every step in the timeline", async () => {
    const manager = await signIn(world.app, managerEmail("M-MNL-1"));
    const qa = await signIn(world.app, "qa.mnl@demo.example");
    const id = await openDsatOf("M-MNL-1");

    const start = await detail(manager, id);
    expect(start.status).toBe("open");
    expect(start.allowed).toEqual({ work: true, review: false });
    expect(start.events[0]!.action).toBe("created"); // logged by ingestion

    // 1. Save a draft: status moves to in_review, driver comes from the category's top level
    const saved = await fillIn(manager, id);
    expect(saved.status).toBe("in_review");
    expect(saved.driver).toBe("billing");
    expect(saved.categoryPath.map((c) => c.code)).toEqual(["billing", "double_charge"]);
    expect(saved.version).toBe(start.version + 1);

    // 2. Submit
    const submitted = await manager.post(`/api/dsats/${id}/action`).send({ version: saved.version });
    expect(submitted.status).toBe(200);
    expect(submitted.body.status).toBe("actioned");
    expect(submitted.body.qaStatus).toBe("pending");
    expect(submitted.body.allowed).toEqual({ work: false, review: false }); // locked for the manager now

    // The manager can't change it any more
    const late = await manager.patch(`/api/dsats/${id}`).send({ version: submitted.body.version, rootCause: "changed my mind" });
    expect(late.status).toBe(409);

    // 3. QA sees it can review, and approves
    expect((await detail(qa, id)).allowed.review).toBe(true);
    const approved = await qa.post(`/api/dsats/${id}/review`).send({ version: submitted.body.version, decision: "approve" });
    expect(approved.status).toBe(200);
    expect(approved.body.qaStatus).toBe("approved");
    expect(approved.body.qaBy.name).toBe("Northgate Support QA");

    const actions = (approved.body as DsatDetail).events.map((e) => e.action);
    // M6: approving also queues the coaching email, in the same transaction
    expect(actions).toEqual(["created", "started", "saved", "actioned", "qa_approved", "email_queued"]);
  });

  it("QA can send it back with a note; the manager fixes it and re-submits", async () => {
    const manager = await signIn(world.app, managerEmail("M-MNL-1"));
    const qa = await signIn(world.app, "qa.mnl@demo.example");
    const id = await openDsatOf("M-MNL-1");

    const filled = await fillIn(manager, id);
    const submitted = (await manager.post(`/api/dsats/${id}/action`).send({ version: filled.version })).body;

    // Returning needs a note
    expect((await qa.post(`/api/dsats/${id}/review`).send({ version: submitted.version, decision: "return" })).status).toBe(400);
    const returned = await qa.post(`/api/dsats/${id}/review`).send({ version: submitted.version, decision: "return", note: "Root cause is vague: which retry?" });
    expect(returned.body.status).toBe("in_review");
    expect(returned.body.qaStatus).toBe("returned");
    expect(returned.body.qaNote).toBe("Root cause is vague: which retry?");
    expect((await manager.get("/api/dsats/counts")).body.returned).toBeGreaterThanOrEqual(1);

    // Back on the manager's list, editable again
    const fixed = await manager.patch(`/api/dsats/${id}`).send({ version: returned.body.version, rootCause: "Payment gateway retry after a timeout created a second charge." });
    expect(fixed.status).toBe(200);
    const again = await manager.post(`/api/dsats/${id}/action`).send({ version: fixed.body.version });
    expect(again.body.qaStatus).toBe("pending");
    expect(again.body.qaNote).toBeNull(); // the old note now lives in the timeline
    expect((again.body as DsatDetail).events.some((e) => e.action === "qa_returned" && e.note?.includes("vague"))).toBe(true);
  });
});

describe("rules", () => {
  it("won't submit until everything is filled in, and says what's missing", async () => {
    const manager = await signIn(world.app, managerEmail("M-MNL-2"));
    const id = await openDsatOf("M-MNL-2");
    const d = await detail(manager, id);

    const res = await manager.post(`/api/dsats/${id}/action`).send({ version: d.version });
    expect(res.status).toBe(400);
    expect(res.body.details).toHaveLength(4); // category, controllable, root cause, coaching note
  });

  it("refuses a save based on an old version (someone else saved first): 409, nothing lost", async () => {
    const manager = await signIn(world.app, managerEmail("M-MNL-2"));
    const siteAdmin = await signIn(world.app, "siteadmin.mnl@demo.example");
    const id = await openDsatOf("M-MNL-2");
    const loaded = await detail(manager, id);

    // Both open the same version; the site admin saves first
    expect((await siteAdmin.patch(`/api/dsats/${id}`).send({ version: loaded.version, rootCause: "Site admin's analysis of the case." })).status).toBe(200);
    const stale = await manager.patch(`/api/dsats/${id}`).send({ version: loaded.version, rootCause: "Manager's analysis." });
    expect(stale.status).toBe(409);
    expect((await detail(manager, id)).rootCause).toBe("Site admin's analysis of the case."); // not overwritten
  });

  it("nobody can approve their own work (four-eyes rule)", async () => {
    const siteAdmin = await signIn(world.app, "siteadmin.mnl@demo.example"); // can work AND review
    const id = await openDsatOf("M-MNL-2");
    const filled = await fillIn(siteAdmin, id);
    const submitted = (await siteAdmin.post(`/api/dsats/${id}/action`).send({ version: filled.version })).body;

    expect(submitted.allowed.review).toBe(false);
    expect((await siteAdmin.post(`/api/dsats/${id}/review`).send({ version: submitted.version, decision: "approve" })).status).toBe(403);
    const qa = await signIn(world.app, "qa.mnl@demo.example");
    expect((await qa.post(`/api/dsats/${id}/review`).send({ version: submitted.version, decision: "approve" })).status).toBe(200);
  });

  it("each role can do only its own job", async () => {
    const id = await openDsatOf("M-MNL-1");
    const v = (await detail(await signIn(world.app, ADMIN_EMAIL), id)).version;
    const patch = async (email: string) => (await (await signIn(world.app, email)).patch(`/api/dsats/${id}`).send({ version: v, rootCause: "x".repeat(12) })).status;

    expect(await patch("viewer.mnl@demo.example")).toBe(403); // read only
    expect(await patch("qa.mnl@demo.example")).toBe(403); // reviews, doesn't work
    expect(await patch(managerEmail("M-MNL-2"))).toBe(404); // other team, same site: invisible
    expect(await patch(managerEmail("M-LIS-1"))).toBe(404); // other site: invisible
    expect(await patch("siteadmin.lis@demo.example")).toBe(404);

    const manager = await signIn(world.app, managerEmail("M-MNL-1"));
    expect((await manager.post(`/api/dsats/${id}/review`).send({ version: v, decision: "approve" })).status).toBe(403);
  });

  it("a withdrawn DSAT is read-only", async () => {
    const id = await openDsatOf("M-KRK-1");
    const [row] = await world.db.select().from(dsats).where(eq(dsats.id, id));
    const [survey] = await world.db.select().from(surveyResponses).where(eq(surveyResponses.caseId, row!.caseId));
    // The customer re-submits with a 5: the next poll withdraws the DSAT
    world.addVendorSurvey({
      survey_id: "S-9200000",
      case_id: survey!.caseId,
      responded_at: new Date(END.getTime() + 5000).toISOString(),
      channel: survey!.channel as "chat",
      product: survey!.product,
      language: survey!.language as "en",
      agent_id: survey!.agentId,
      scores: { csat: 5, ces: 7, fcr: true },
      comment: null,
    });
    await world.ingestion.runPoll();

    const manager = await signIn(world.app, managerEmail("M-KRK-1"));
    const d = await detail(manager, id);
    expect(d.status).toBe("withdrawn");
    expect(d.allowed.work).toBe(false);
    expect(d.events.at(-1)!.action).toBe("withdrawn");
    expect((await manager.patch(`/api/dsats/${id}`).send({ version: d.version, rootCause: "too late now" })).status).toBe(409);
  });
});

describe("the queue", () => {
  it("tab counts match the lists, and add up to everything in scope", async () => {
    const siteAdmin = await signIn(world.app, "siteadmin.mnl@demo.example");
    const counts = (await siteAdmin.get("/api/dsats/counts")).body;

    for (const tab of ["todo", "waitingQa", "approved", "withdrawn"] as const) {
      const list = await siteAdmin.get(`/api/dsats?tab=${tab}&limit=1`);
      expect(list.body.total, tab).toBe(counts[tab]);
    }
    const all = (await siteAdmin.get("/api/dsats?limit=1")).body.total;
    expect(counts.todo + counts.waitingQa + counts.approved + counts.withdrawn).toBe(all);
    expect(counts.approved).toBeGreaterThanOrEqual(2); // from the flow tests above
  });

  it("sorts oldest first for working through a backlog", async () => {
    const manager = await signIn(world.app, managerEmail("M-PNQ-1"));
    const page = (await manager.get("/api/dsats?tab=todo&sort=oldest&limit=20")).body;
    const times = page.items.map((d: { respondedAt: string }) => d.respondedAt);
    expect(times).toEqual([...times].sort());

    // A cursor from one sort order can't be used with the other
    if (page.nextCursor) expect((await manager.get(`/api/dsats?sort=newest&cursor=${page.nextCursor}`)).status).toBe(400);
  });

  it("filters narrow WITHIN your scope but can never widen it", async () => {
    const manager = await signIn(world.app, managerEmail("M-MNL-1"));
    expect((await manager.get("/api/dsats?managerId=M-LIS-1")).body.total).toBe(0);

    const admin = await signIn(world.app, ADMIN_EMAIL);
    const billing = (await admin.get("/api/dsats?driver=billing&limit=100")).body;
    expect(billing.total).toBeGreaterThan(0);
    expect(billing.items.every((d: { driver: string }) => d.driver === "billing")).toBe(true);
  });
});

describe("categories", () => {
  it("starts with the 7 drivers, each with English + Japanese reasons", async () => {
    expect(await ensureDefaultCategories(world.db)).toBe(0); // already there: adds nothing
    const top = categories.filter((c) => c.level === 1).map((c) => c.code);
    expect(top).toEqual([...DSAT_DRIVERS]);
    for (const c of categories) expect(c.labelJa.length).toBeGreaterThan(0);
    expect(categories.some((c) => c.level === 3)).toBe(true);
  });

  it("admins add and switch off reasons; switched-off ones can't be picked", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const viewer = await signIn(world.app, "viewer.mnl@demo.example");

    expect((await viewer.post("/api/dsat-categories").send({ parentId: category("billing").id, labelEn: "Tax error", labelJa: "税金の誤り" })).status).toBe(403);
    const created = await admin.post("/api/dsat-categories").send({ parentId: category("billing").id, labelEn: "Tax error", labelJa: "税金の誤り" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ level: 2, code: "tax_error" });

    // No 4th level, and the drivers can't be switched off
    expect((await admin.post("/api/dsat-categories").send({ parentId: category("crash").id, labelEn: "Too deep", labelJa: "深すぎ" })).status).toBe(400);
    expect((await admin.patch(`/api/dsat-categories/${category("billing").id}`).send({ active: false })).status).toBe(400);

    // Switch it off: gone from the form, still visible to admins, and can't be saved
    await admin.patch(`/api/dsat-categories/${created.body.id}`).send({ active: false });
    expect((await viewer.get("/api/dsat-categories")).body.categories.some((c: DsatCategory) => c.id === created.body.id)).toBe(false);
    expect((await admin.get("/api/dsat-categories?all=true")).body.categories.some((c: DsatCategory) => c.id === created.body.id)).toBe(true);

    const id = await openDsatOf("M-TYO-1");
    const manager = await signIn(world.app, managerEmail("M-TYO-1"));
    const d = await detail(manager, id);
    expect((await manager.patch(`/api/dsats/${id}`).send({ version: d.version, categoryId: created.body.id })).status).toBe(400);
  });
});
