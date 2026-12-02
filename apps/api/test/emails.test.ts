/**
 * M6: coaching emails (transactional outbox + sender) and the fix library.
 * Real HTTP, real logins, real database; the only fake is the mail server
 * (MemoryTransport), which the tests can read and make fail.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { DsatDetailSchema, FixListResponseSchema, EmailDetailSchema, MAX_EMAIL_ATTEMPTS, type DsatCategory, type DsatDetail } from "@csat-pulse/shared";
import { dsatEvents, dsats, emailOutbox, surveyResponses } from "../src/db/schema.js";
import { EmailSender } from "../src/emails/sender.js";
import { queueCoachingEmail } from "../src/emails/outbox.js";
import { escapeHtml } from "../src/emails/templates.js";
import { MemoryTransport } from "../src/emails/transport.js";
import { ADMIN_EMAIL, createTestWorld, signIn } from "./helpers.js";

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
const minutes = (n: number) => (world.clock.offsetMs += n * 60_000);
const detail = async (agent: Agent, id: number): Promise<DsatDetail> => DsatDetailSchema.parse((await agent.get(`/api/dsats/${id}`)).body);

/** An open DSAT of a manager's team (a different one each call) */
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

interface Work {
  categoryCode?: string;
  rootCause?: string;
  coachingNote?: string;
  controllable?: boolean;
}

/** Manager fills in + submits; returns the submitted detail (QA still to decide) */
async function submit(managerId: string, work: Work = {}) {
  const manager = await signIn(world.app, managerEmail(managerId));
  const id = await openDsatOf(managerId);
  const d = await detail(manager, id);
  const saved = await manager.patch(`/api/dsats/${id}`).send({
    version: d.version,
    categoryId: category(work.categoryCode ?? "double_charge").id,
    controllable: work.controllable ?? false,
    rootCause: work.rootCause ?? "Billing system charged the renewal twice after a retry.",
    coachingNote: work.coachingNote ?? "Escalate double charges to billing on first contact and confirm the refund date.",
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const submitted = await manager.post(`/api/dsats/${id}/action`).send({ version: saved.body.version });
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  return DsatDetailSchema.parse(submitted.body);
}

/** Full flow up to QA approval; returns the approved detail */
async function approve(managerId: string, work: Work = {}) {
  const submitted = await submit(managerId, work);
  const qa = await signIn(world.app, `qa.${managerId.split("-")[1]!.toLowerCase()}@demo.example`);
  const res = await qa.post(`/api/dsats/${submitted.id}/review`).send({ version: submitted.version, decision: "approve" });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return DsatDetailSchema.parse(res.body);
}

const outboxFor = (dsatId: number) => world.db.select().from(emailOutbox).where(eq(emailOutbox.dsatId, dsatId));

/** Send what's due, and clear the fake mail server first */
async function sendDue() {
  world.mail.sent.length = 0;
  return world.emailSender.processDue();
}

// ---------------------------------------------------------------------------

describe("queueing: the email is part of the approval", () => {
  it("approving queues ONE email to the agent, copying their manager, and the sender delivers it", async () => {
    const approved = await approve("M-MNL-1");
    const [email, ...more] = await outboxFor(approved.id);
    expect(more).toHaveLength(0);
    expect(email!.status).toBe("pending");

    const agent = world.dataset.roster.agents.find((a) => a.agent_id === approved.agentId)!;
    const manager = world.dataset.roster.managers.find((m) => m.manager_id === "M-MNL-1")!;
    expect(email!.toEmail).toBe(agent.email);
    expect(email!.ccEmail).toBe(manager.email);
    expect(email!.subject).toBe(`Coaching for case ${approved.caseId}: Billing > Charged twice`);
    expect(email!.textBody).toContain("Escalate double charges to billing on first contact");
    expect(email!.textBody).toContain("Reviewed by Northgate Support QA.");

    const result = await sendDue();
    expect(result.sent).toBeGreaterThanOrEqual(1);
    const message = world.mail.sent.find((m) => m.subject === email!.subject)!;
    expect(message.to).toBe(`${agent.name} <${agent.email}>`);
    expect(message.from).toBe(world.config.EMAIL_FROM);

    const [after] = await outboxFor(approved.id);
    expect(after!.status).toBe("sent");
    expect(after!.attempts).toBe(1);
    // The timeline tells the whole story
    const actions = (await detail(await signIn(world.app, ADMIN_EMAIL), approved.id)).events.map((e) => e.action);
    expect(actions.slice(-3)).toEqual(["qa_approved", "email_queued", "email_sent"]);
  });

  it("sending back to the manager sends no email; a stale approval (409) queues nothing", async () => {
    const submitted = await submit("M-MNL-2");
    const qa = await signIn(world.app, "qa.mnl@demo.example");
    const stale = await qa.post(`/api/dsats/${submitted.id}/review`).send({ version: submitted.version - 1, decision: "approve" });
    expect(stale.status).toBe(409);
    const returned = await qa.post(`/api/dsats/${submitted.id}/review`).send({ version: submitted.version, decision: "return", note: "Which retry caused it?" });
    expect(returned.status).toBe(200);
    expect(await outboxFor(submitted.id)).toHaveLength(0);
  });

  it("if queueing the email fails, the approval is rolled back too (same transaction)", async () => {
    const submitted = await submit("M-KRK-1");
    // Make the database refuse any new outbox row, the way a real failure would
    await world.db.execute(sql`create function refuse_email() returns trigger language plpgsql as $$ begin raise exception 'outbox is broken'; end $$`);
    await world.db.execute(sql`create trigger refuse_email before insert on email_outbox for each row execute function refuse_email()`);
    try {
      const qa = await signIn(world.app, "qa.krk@demo.example");
      const res = await qa.post(`/api/dsats/${submitted.id}/review`).send({ version: submitted.version, decision: "approve" });
      expect(res.status).toBe(500);
    } finally {
      await world.db.execute(sql`drop trigger refuse_email on email_outbox`);
      await world.db.execute(sql`drop function refuse_email()`);
    }
    // Still waiting for QA, same version, no "approved" in the timeline
    const after = await detail(await signIn(world.app, ADMIN_EMAIL), submitted.id);
    expect(after.qaStatus).toBe("pending");
    expect(after.version).toBe(submitted.version);
    expect(after.events.some((e) => e.action === "qa_approved")).toBe(false);
    expect(await outboxFor(submitted.id)).toHaveLength(0);
  });

  it("never queues two coaching emails for the same DSAT", async () => {
    const approved = await approve("M-KRK-2");
    expect(await queueCoachingEmail(world.db, approved.id, approved.qaBy!.id)).toBe("already_queued");
    expect(await outboxFor(approved.id)).toHaveLength(1);
  });

  it("an agent missing from the roster: approval still works, the timeline says why no email", async () => {
    const submitted = await submit("M-LIS-1");
    await world.db.update(surveyResponses).set({ agentId: "A-LEFT-COMPANY" }).where(eq(surveyResponses.caseId, submitted.caseId));
    const qa = await signIn(world.app, "qa.lis@demo.example");
    const res = await qa.post(`/api/dsats/${submitted.id}/review`).send({ version: submitted.version, decision: "approve" });
    expect(res.status).toBe(200);
    expect(await outboxFor(submitted.id)).toHaveLength(0);
    expect((res.body as DsatDetail).events.at(-1)!.action).toBe("email_skipped");
  });
});

describe("content", () => {
  it("escapes anything typed by people, so it can't change the email's HTML", async () => {
    const submitted = await submit("M-LIS-2", {
      coachingNote: 'Never paste links like <a href="http://evil.example">this</a> & always confirm the refund.',
    });
    await world.db.update(surveyResponses).set({ comment: `<script>alert("hi")</script> Charged twice!` }).where(eq(surveyResponses.caseId, submitted.caseId));
    const qa = await signIn(world.app, "qa.lis@demo.example");
    await qa.post(`/api/dsats/${submitted.id}/review`).send({ version: submitted.version, decision: "approve" });

    const [email] = await outboxFor(submitted.id);
    expect(email!.htmlBody).not.toContain("<script>");
    expect(email!.htmlBody).not.toContain('<a href="http://evil.example">');
    expect(email!.htmlBody).toContain("&lt;script&gt;alert(&quot;hi&quot;)&lt;/script&gt;");
    expect(email!.htmlBody).toContain("&amp; always confirm");
    // The plain-text version shows it as written (text can't run anything)
    expect(email!.textBody).toContain(`<script>alert("hi")</script> Charged twice!`);
    expect(escapeHtml(`'"<>&`)).toBe("&#39;&quot;&lt;&gt;&amp;");
  });

  it("Tokyo cases get the email in Japanese, with Japanese category names", async () => {
    const approved = await approve("M-TYO-1");
    const [email] = await outboxFor(approved.id);
    expect(email!.language).toBe("ja");
    expect(email!.subject).toBe(`ケース ${approved.caseId} のフィードバック：${category("billing").labelJa} > ${category("double_charge").labelJa}`);
    expect(email!.textBody).toContain("今後の対策");
  });

  it("leaves out tips that only repeat the email's own advice", async () => {
    // Same default note as the earlier "Charged twice" approvals
    const approved = await approve("M-PNQ-2");
    const [email] = await outboxFor(approved.id);
    expect(email!.textBody).toContain("Escalate double charges to billing on first contact"); // its own advice...
    expect(email!.textBody).not.toContain("- Escalate double charges"); // ...is not listed again as another team's tip
  });

  it("adds how others fixed the same issue: other approved notes, no names", async () => {
    // Two earlier approvals in "Charged twice" exist from the tests above (MNL, KRK)
    const approved = await approve("M-PNQ-1", { coachingNote: "Check the payment log before promising a refund date." });
    const [email] = await outboxFor(approved.id);
    expect(email!.textBody).toContain("How others fixed the same issue:");
    expect(email!.textBody).toContain("- Escalate double charges to billing on first contact");
    expect(email!.textBody).not.toContain("- Check the payment log"); // its own note isn't repeated as an "other"
    // Both earlier approvals used the same words: the tip appears once, not twice
    expect(email!.textBody.split("- Escalate double charges").length - 1).toBe(1);
  });
});

describe("delivery: retries, giving up, and never sending twice", () => {
  it("retries with growing waits, then delivers", async () => {
    await sendDue(); // clear anything already due
    const approved = await approve("M-PNQ-2");
    world.mail.failNext = 2;

    expect((await sendDue()).retrying).toBe(1);
    let [email] = await outboxFor(approved.id);
    expect(email!.attempts).toBe(1);
    expect(email!.lastError).toBe("Mail server unavailable");

    expect((await sendDue()).retrying).toBe(0); // not due yet: waits 1 minute
    minutes(1.5);
    expect((await sendDue()).retrying).toBe(1); // 2nd failure: now waits 5 minutes
    minutes(3);
    expect((await sendDue()).sent).toBe(0);
    minutes(3);
    expect((await sendDue()).sent).toBe(1);
    [email] = await outboxFor(approved.id);
    expect(email!.status).toBe("sent");
    expect(email!.attempts).toBe(3);
  });

  it(`gives up after ${MAX_EMAIL_ATTEMPTS} tries; an admin can retry it`, async () => {
    const approved = await approve("M-MNL-1", { categoryCode: "double_charge" });
    world.mail.failNext = 100;
    for (let i = 0; i < MAX_EMAIL_ATTEMPTS; i++) {
      await sendDue();
      minutes(200); // past the longest wait
    }
    world.mail.failNext = 0;
    let [email] = await outboxFor(approved.id);
    expect(email!.status).toBe("failed");
    expect(email!.attempts).toBe(MAX_EMAIL_ATTEMPTS);
    const events = await world.db.select().from(dsatEvents).where(eq(dsatEvents.dsatId, approved.id));
    expect(events.some((e) => e.action === "email_failed")).toBe(true);

    // A manager can see it but not retry it; the admin can
    const manager = await signIn(world.app, managerEmail("M-MNL-1"));
    expect((await manager.get(`/api/emails?status=failed`)).body.items.some((e: { id: number }) => e.id === email!.id)).toBe(true);
    expect((await manager.post(`/api/emails/${email!.id}/retry`)).status).toBe(403);
    const admin = await signIn(world.app, ADMIN_EMAIL);
    expect((await admin.post(`/api/emails/${email!.id}/retry`)).status).toBe(200);
    expect((await admin.post(`/api/emails/${email!.id}/retry`)).status).toBe(409); // only failed ones

    expect((await sendDue()).sent).toBeGreaterThanOrEqual(1);
    [email] = await outboxFor(approved.id);
    expect(email!.status).toBe("sent");
  });

  it("two senders working at once (two API servers) deliver each email exactly once", async () => {
    await sendDue();
    const ids = [(await approve("M-KRK-1")).id, (await approve("M-KRK-2")).id, (await approve("M-PNQ-1")).id];
    const mailA = new MemoryTransport();
    const mailB = new MemoryTransport();
    const now = () => new Date(Date.now() + world.clock.offsetMs);
    const a = new EmailSender(world.db, mailA, { from: "a@x.example", now, batchSize: 2 });
    const b = new EmailSender(world.db, mailB, { from: "b@x.example", now, batchSize: 2 });

    await Promise.all([a.processDue(), b.processDue(), a.processDue(), b.processDue()]);
    const subjects = [...mailA.sent, ...mailB.sent].map((m) => m.subject);
    expect(new Set(subjects).size).toBe(subjects.length); // no duplicates
    for (const id of ids) expect((await outboxFor(id))[0]!.status).toBe("sent");
  });
});

describe("the Emails page API", () => {
  it("is scoped like the DSATs: a manager sees only their team's emails", async () => {
    const mine = await approve("M-LIS-2");
    const [email] = await outboxFor(mine.id);
    const own = await signIn(world.app, managerEmail("M-LIS-2"));
    const other = await signIn(world.app, managerEmail("M-LIS-1"));

    const list = (await own.get("/api/emails")).body;
    expect(list.items.some((e: { id: number }) => e.id === email!.id)).toBe(true);
    expect(list.counts.pending + list.counts.sent + list.counts.failed).toBeGreaterThan(0);
    const detailRes = await own.get(`/api/emails/${email!.id}`);
    expect(EmailDetailSchema.parse(detailRes.body).htmlBody).toContain("<div");

    expect((await other.get("/api/emails")).body.items.some((e: { id: number }) => e.id === email!.id)).toBe(false);
    expect((await other.get(`/api/emails/${email!.id}`)).status).toBe(404);
    expect((await (await signIn(world.app, "viewer.lis@demo.example")).get("/api/emails")).status).toBe(403);
  });

  it("pages newest first", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const first = (await admin.get("/api/emails?limit=2")).body;
    expect(first.items).toHaveLength(2);
    const second = (await admin.get(`/api/emails?limit=2&cursor=${first.nextCursor}`)).body;
    expect(second.items[0].id).toBeLessThan(first.items[1].id);
  });
});

// ---------------------------------------------------------------------------

describe("fix library", () => {
  beforeAll(async () => {
    await approve("M-MNL-2", {
      categoryCode: "double_charge",
      rootCause: "Customer was refunded late because the agent promised a same-day refund.",
      coachingNote: "Only promise refunds within the published 5 working days.",
    });
    await approve("M-TYO-2", {
      rootCause: "請求が二重になり、返金の案内が遅れた。",
      coachingNote: "初回の連絡で返金手続きを案内する。",
    });
  });

  const search = async (agent: Agent, query: string) => {
    const res = await agent.get(`/api/fixes?${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return FixListResponseSchema.parse(res.body);
  };

  it("lists only QA-approved work, and carries no names", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const all = await search(admin, "limit=50");
    const approvedCount = await world.db.$count(dsats, and(eq(dsats.status, "actioned"), eq(dsats.qaStatus, "approved")));
    expect(all.total).toBe(approvedCount);
    const json = JSON.stringify(all);
    for (const word of ["agentName", "agentId", "managerName", "comment", "caseId"]) expect(json).not.toContain(word);
    for (const a of world.dataset.roster.agents) expect(json).not.toContain(a.email);
  });

  it("full-text search understands word forms: 'refund' finds 'refunded' and 'refunds'", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const found = await search(admin, "q=refund");
    expect(found.items.some((f) => f.rootCause.includes("refunded late"))).toBe(true);
    // The best match (it mentions refunds several times) comes first
    expect(found.items[0]!.coachingNote).toContain("Only promise refunds");
    expect((await search(admin, "q=xylophone")).total).toBe(0);
  });

  it("finds Japanese text and partial words too (substring match)", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    expect((await search(admin, `q=${encodeURIComponent("返金")}`)).items.some((f) => f.coachingNote.includes("返金手続き"))).toBe(true);
    expect((await search(admin, "q=escal")).items.some((f) => f.coachingNote.startsWith("Escalate"))).toBe(true);
    expect((await search(admin, `q=${encodeURIComponent("100%_")}`)).total).toBe(0); // % and _ are literal
  });

  it("a category includes everything under it", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const billing = await search(admin, `categoryId=${category("billing").id}&limit=50`);
    expect(billing.total).toBeGreaterThan(0);
    expect(billing.items.every((f) => f.categoryPath[0]!.code === "billing")).toBe(true);
  });

  it("everyone can read it; the case link is only there for DSATs in your own scope", async () => {
    const lisManager = await signIn(world.app, managerEmail("M-LIS-2"));
    const page = await search(lisManager, "limit=50");
    expect(page.items.some((f) => f.siteCode === "MNL")).toBe(true); // shared across sites
    for (const f of page.items) {
      if (f.siteCode !== "LIS") expect(f.dsatId).toBeNull();
    }
    expect(page.items.some((f) => f.siteCode === "LIS" && f.dsatId !== null)).toBe(true);

    expect((await (await signIn(world.app, "viewer.pnq@demo.example")).get("/api/fixes")).status).toBe(200);
    const anonymous = await (await import("supertest")).default(world.app).get("/api/fixes");
    expect(anonymous.status).toBe(401);
  });

  it("pages through results", async () => {
    const admin = await signIn(world.app, ADMIN_EMAIL);
    const first = await search(admin, "limit=3");
    const second = await search(admin, `limit=3&cursor=${first.nextCursor}`);
    expect(new Set([...first.items, ...second.items].map((f) => f.id)).size).toBe(6);
    expect((await admin.get("/api/fixes?cursor=nope")).status).toBe(400);
  });
});
