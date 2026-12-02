/**
 * Putting emails INTO the outbox. Called inside the approval transaction
 * (dsats/workflow.ts), so the email exists if and only if the approval does.
 * Nothing here talks to a mail server: that's the sender's job (sender.ts).
 */
import { and, desc, eq, ne } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { agents, dsatEvents, dsats, emailOutbox, managers, surveyResponses, users } from "../db/schema.js";
import { loadCategories, pathTo } from "../dsats/categories.js";
import { toLang } from "./lang.js";
import { renderCoachingEmail } from "./templates.js";

/** How many "how others fixed it" tips to add to an email */
const OTHER_FIXES = 2;

/**
 * Queue the coaching email for an approved DSAT.
 * `db` is the transaction, so this all commits or rolls back with the approval.
 * Returns what happened, for the caller and the tests.
 */
export async function queueCoachingEmail(db: Db, dsatId: number, userId: number): Promise<"queued" | "already_queued" | "no_agent_email"> {
  // Everything the email needs in one query: the DSAT, its survey, the agent, their manager, the QA reviewer
  const [row] = await db
    .select({
      dsat: dsats,
      response: surveyResponses,
      agentName: agents.name,
      agentEmail: agents.email,
      managerName: managers.name,
      managerEmail: managers.email,
      qaName: users.name,
    })
    .from(dsats)
    .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
    .leftJoin(agents, eq(surveyResponses.agentId, agents.id))
    .leftJoin(managers, eq(surveyResponses.managerId, managers.id))
    .leftJoin(users, eq(dsats.qaById, users.id))
    .where(eq(dsats.id, dsatId))
    .limit(1);
  if (!row) throw new Error(`DSAT ${dsatId} not found`);

  // An agent missing from the roster (e.g. left the company) has no address:
  // record that in the timeline instead of failing the approval
  if (!row.agentEmail || !row.agentName) {
    await db.insert(dsatEvents).values({ dsatId, userId, action: "email_skipped", note: "The agent isn't in the roster, so no coaching email was sent" });
    return "no_agent_email";
  }

  const { dsat: d, response: r } = row;
  const lang = toLang(r.language); // Tokyo cases are in Japanese
  const categories = d.categoryId ? await loadCategories(db) : [];
  const categoryPath = d.categoryId ? pathTo(d.categoryId, categories).map((c) => (lang === "ja" ? c.labelJa : c.labelEn)) : [];

  // "How others fixed the same issue": the newest approved coaching notes in
  // the SAME category, from any site. Only the note travels, never who wrote it or who it was about.
  const others = d.categoryId
    ? await db
        .select({ note: dsats.coachingNote })
        .from(dsats)
        .where(and(eq(dsats.categoryId, d.categoryId), eq(dsats.status, "actioned"), eq(dsats.qaStatus, "approved"), ne(dsats.id, dsatId)))
        .orderBy(desc(dsats.qaAt), desc(dsats.id))
        .limit(10) // a few extra, so we still have OTHER_FIXES after dropping repeats
    : [];
  // Teams often reuse the same wording: show each tip once, and not if it's this email's own advice
  const own = d.coachingNote?.trim();
  const otherFixes = [...new Set(others.map((o) => o.note?.trim()).filter((n): n is string => !!n && n !== own))].slice(0, OTHER_FIXES);

  const email = renderCoachingEmail(
    {
      agentName: row.agentName,
      managerName: row.managerName,
      caseId: d.caseId,
      respondedAt: r.respondedAt,
      product: r.product,
      channel: r.channel as "chat" | "phone" | "email",
      csat: r.csat,
      comment: r.comment,
      categoryPath,
      controllable: d.controllable,
      rootCause: d.rootCause ?? "",
      coachingNote: d.coachingNote ?? "",
      approvedBy: row.qaName,
      otherFixes,
    },
    lang,
  );

  // ON CONFLICT DO NOTHING + the unique (kind, dsat_id) index = never two coaching emails for one DSAT
  const inserted = await db
    .insert(emailOutbox)
    .values({
      kind: "dsat_coaching",
      dsatId,
      toEmail: row.agentEmail,
      toName: row.agentName,
      ccEmail: row.managerEmail,
      language: lang,
      subject: email.subject,
      textBody: email.text,
      htmlBody: email.html,
    })
    .onConflictDoNothing()
    .returning({ id: emailOutbox.id });
  if (inserted.length === 0) return "already_queued";

  await db.insert(dsatEvents).values({ dsatId, userId, action: "email_queued", note: `Coaching email to ${row.agentName} <${row.agentEmail}>` });
  return "queued";
}
