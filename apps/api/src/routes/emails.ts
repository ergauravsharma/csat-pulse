/**
 * /api/emails: the email outbox (M6), so people can see what was sent,
 * what's waiting, and what failed. Limited to your scope like the DSATs
 * the emails are about (M3): a manager sees their own team's emails.
 *
 *   GET  /api/emails?status=pending|sent|failed&cursor=   newest first, with counts
 *   GET  /api/emails/:id                                   the full message (text + HTML)
 *   POST /api/emails/:id/retry                             a failed email goes back in the queue (admins)
 *   POST /api/emails/send-now                              run the sender now instead of waiting (admins)
 *
 * Viewers can't see coaching emails: they are about named agents.
 */
import { EMAIL_STATUSES, type EmailDetail, type EmailListItem, type EmailListResponse } from "@csat-pulse/shared";
import { and, count, desc, eq, lt, type SQL } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { dsats, emailOutbox, surveyResponses } from "../db/schema.js";
import { requireRole } from "../auth/middleware.js";
import { responsesInScope } from "../auth/scope.js";
import type { EmailSender } from "../emails/sender.js";

const ListQuerySchema = z.object({
  status: z.enum(EMAIL_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.coerce.number().int().positive().optional(), // the last id you got
});

const listColumns = {
  id: emailOutbox.id,
  kind: emailOutbox.kind,
  dsatId: emailOutbox.dsatId,
  caseId: dsats.caseId,
  toName: emailOutbox.toName,
  toEmail: emailOutbox.toEmail,
  ccEmail: emailOutbox.ccEmail,
  language: emailOutbox.language,
  subject: emailOutbox.subject,
  status: emailOutbox.status,
  attempts: emailOutbox.attempts,
  lastError: emailOutbox.lastError,
  nextAttemptAt: emailOutbox.nextAttemptAt,
  createdAt: emailOutbox.createdAt,
  sentAt: emailOutbox.sentAt,
};

/** Database row -> API shape (dates as ISO strings, enums checked) */
function toItem(r: {
  [K in keyof Omit<EmailListItem, "nextAttemptAt" | "createdAt" | "sentAt" | "language" | "status">]: EmailListItem[K];
} & { language: string; status: string; nextAttemptAt: Date; createdAt: Date; sentAt: Date | null }): EmailListItem {
  return {
    ...r,
    language: r.language === "ja" ? "ja" : "en",
    status: r.status as EmailListItem["status"],
    nextAttemptAt: r.nextAttemptAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
    sentAt: r.sentAt ? r.sentAt.toISOString() : null,
  };
}

export function emailsRouter(db: Db, sender: EmailSender) {
  const router = Router();
  router.use(requireRole("admin", "site_admin", "manager", "qa"));
  const adminOnly = requireRole("admin", "site_admin");

  // Every query joins email -> DSAT -> survey, so the M3 scope (a condition on the survey) applies to emails too

  router.get("/", async (req, res) => {
    const query = ListQuerySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: query.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      return;
    }
    const { status, limit, cursor } = query.data;
    const scope = responsesInScope(req.scope!);
    const filters: (SQL | undefined)[] = [scope, status ? eq(emailOutbox.status, status) : undefined, cursor ? lt(emailOutbox.id, cursor) : undefined];

    const rows = await db
      .select(listColumns)
      .from(emailOutbox)
      .innerJoin(dsats, eq(emailOutbox.dsatId, dsats.id))
      .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
      .where(and(...filters))
      .orderBy(desc(emailOutbox.id))
      .limit(limit + 1);

    // Counts per status (for the tabs), same scope, ignoring the status filter
    const countRows = await db
      .select({ status: emailOutbox.status, n: count() })
      .from(emailOutbox)
      .innerJoin(dsats, eq(emailOutbox.dsatId, dsats.id))
      .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
      .where(scope)
      .groupBy(emailOutbox.status);
    const counts = { pending: 0, sent: 0, failed: 0 };
    for (const c of countRows) if (c.status in counts) counts[c.status as keyof typeof counts] = c.n;

    const page = rows.slice(0, limit);
    const body: EmailListResponse = {
      items: page.map(toItem),
      counts,
      nextCursor: rows.length > limit ? String(page[page.length - 1]!.id) : null,
    };
    res.json(body);
  });

  // Registered before /:id so "send-now" isn't read as an id
  router.post("/send-now", adminOnly, async (_req, res) => {
    res.json({ transport: sender.transportName, ...(await sender.processDue()) });
  });

  router.get("/:id", async (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) {
      res.status(404).json({ error: "Email not found" });
      return;
    }
    const [row] = await db
      .select({ ...listColumns, textBody: emailOutbox.textBody, htmlBody: emailOutbox.htmlBody })
      .from(emailOutbox)
      .innerJoin(dsats, eq(emailOutbox.dsatId, dsats.id))
      .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
      .where(and(eq(emailOutbox.id, id.data), responsesInScope(req.scope!)))
      .limit(1);
    // Out of scope looks exactly like "doesn't exist" (404), as with DSATs
    if (!row) {
      res.status(404).json({ error: "Email not found" });
      return;
    }
    const { textBody, htmlBody, ...item } = row;
    const body: EmailDetail = { ...toItem(item), textBody, htmlBody };
    res.json(body);
  });

  router.post("/:id/retry", adminOnly, async (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    // Check scope first: a site admin can only retry their own site's emails
    const [row] = id.success
      ? await db
          .select({ id: emailOutbox.id, status: emailOutbox.status })
          .from(emailOutbox)
          .innerJoin(dsats, eq(emailOutbox.dsatId, dsats.id))
          .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
          .where(and(eq(emailOutbox.id, id.data), responsesInScope(req.scope!)))
          .limit(1)
      : [];
    if (!row) {
      res.status(404).json({ error: "Email not found" });
      return;
    }
    if (!(await sender.retry(row.id))) {
      res.status(409).json({ error: `Only failed emails can be retried (this one is ${row.status})` });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
