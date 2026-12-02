/**
 * Working a DSAT: the rules in one place.
 *
 *   open ──save──> in_review ──submit──> actioned (QA: pending) ──approve──> actioned (QA: approved) + coaching email queued (M6)
 *                     ^                                  │
 *                     └───────────── return (with note) ─┘
 *   withdrawn: the customer re-submitted a good score (ingestion does this; read-only)
 *
 * WHO:
 *   work (save, submit)  manager, site admin, admin: within their scope, while open/in_review
 *   review (QA)          QA, site admin, admin: within their scope, once actioned,
 *                        and never their OWN work (four-eyes rule)
 *   viewer               read only
 *
 * SAFE SAVING (optimistic locking): every change bumps `version`. A save
 * must send the version it loaded; if someone else saved first, the update
 * matches no row and we answer 409 instead of overwriting their work.
 */
import {
  MIN_COACHING_NOTE,
  MIN_ROOT_CAUSE,
  REVIEW_ROLES,
  WORK_ROLES,
  type AuthUser,
  type DsatDetail,
  type DsatDriver,
  type ReviewDsat,
  type SaveDsat,
} from "@csat-pulse/shared";
import { and, asc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "../db/client.js";
import { agents, dsatEvents, dsats, managers, surveyResponses, users } from "../db/schema.js";
import { responsesInScope, type Scope } from "../auth/scope.js";
import { isSelectable, loadCategories, pathTo } from "./categories.js";
import { queueCoachingEmail } from "../emails/outbox.js";

/** An error that carries the HTTP status the route should answer with */
export class WorkflowError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

type DsatRow = typeof dsats.$inferSelect;

/** What this user may do with this DSAT right now */
export function allowedActions(user: AuthUser, dsat: Pick<DsatRow, "status" | "qaStatus" | "actionedById">) {
  return {
    work: WORK_ROLES.includes(user.role) && (dsat.status === "open" || dsat.status === "in_review"),
    review:
      REVIEW_ROLES.includes(user.role) &&
      dsat.status === "actioned" &&
      dsat.qaStatus === "pending" &&
      dsat.actionedById !== user.id, // nobody approves their own work
  };
}

/** The DSAT, only if it's inside the user's scope (else 404, as in M3) */
async function loadInScope(db: Db, id: number, scope: Scope): Promise<DsatRow> {
  const [row] = await db
    .select({ dsat: dsats })
    .from(dsats)
    .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
    .where(and(eq(dsats.id, id), responsesInScope(scope)))
    .limit(1);
  if (!row) throw new WorkflowError("DSAT not found", 404);
  return row.dsat;
}

/**
 * Apply a change ONLY if nobody else changed the DSAT since `version`,
 * and log it in the audit trail, in one transaction.
 * `alsoInTransaction` runs inside the same transaction (M6: queue the coaching email).
 */
async function updateWithVersion(
  db: Db,
  id: number,
  version: number,
  changes: Partial<typeof dsats.$inferInsert>,
  events: { action: string; note?: string | null }[],
  userId: number,
  alsoInTransaction?: (tx: Db) => Promise<unknown>,
): Promise<void> {
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(dsats)
      .set({ ...changes, version: version + 1, updatedAt: new Date() })
      .where(and(eq(dsats.id, id), eq(dsats.version, version)))
      .returning({ id: dsats.id });
    if (updated.length === 0) {
      throw new WorkflowError("Someone else changed this DSAT while you were editing. Reload to see their changes.", 409);
    }
    if (events.length) {
      await tx.insert(dsatEvents).values(events.map((e) => ({ dsatId: id, userId, action: e.action, note: e.note ?? null })));
    }
    // If this throws, the whole transaction (the change above included) is rolled back
    if (alsoInTransaction) await alsoInTransaction(tx);
  });
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

const actionedByUser = alias(users, "actioned_by_user");
const qaByUser = alias(users, "qa_by_user");

export async function getDetail(db: Db, id: number, user: AuthUser, scope: Scope): Promise<DsatDetail> {
  const [row] = await db
    .select({
      dsat: dsats,
      response: surveyResponses,
      agentName: agents.name,
      managerName: managers.name,
      actionedByName: actionedByUser.name,
      qaByName: qaByUser.name,
    })
    .from(dsats)
    .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
    .leftJoin(agents, eq(surveyResponses.agentId, agents.id))
    .leftJoin(managers, eq(surveyResponses.managerId, managers.id))
    .leftJoin(actionedByUser, eq(dsats.actionedById, actionedByUser.id))
    .leftJoin(qaByUser, eq(dsats.qaById, qaByUser.id))
    .where(and(eq(dsats.id, id), responsesInScope(scope)))
    .limit(1);
  if (!row) throw new WorkflowError("DSAT not found", 404);

  const events = await db
    .select({ id: dsatEvents.id, action: dsatEvents.action, note: dsatEvents.note, userName: users.name, createdAt: dsatEvents.createdAt })
    .from(dsatEvents)
    .leftJoin(users, eq(dsatEvents.userId, users.id))
    .where(eq(dsatEvents.dsatId, id))
    .orderBy(asc(dsatEvents.createdAt), asc(dsatEvents.id));

  const categories = row.dsat.categoryId ? await loadCategories(db) : [];
  const { dsat: d, response: r } = row;
  const iso = (t: Date | null) => (t ? t.toISOString() : null);

  return {
    id: d.id,
    caseId: d.caseId,
    status: d.status as DsatDetail["status"],
    qaStatus: d.qaStatus as DsatDetail["qaStatus"],
    driver: d.driver as DsatDriver | null,
    respondedAt: r.respondedAt.toISOString(),
    siteCode: r.siteCode,
    managerId: r.managerId,
    managerName: row.managerName,
    agentId: r.agentId,
    agentName: row.agentName,
    product: r.product,
    channel: r.channel as DsatDetail["channel"],
    csat: r.csat,
    comment: r.comment,
    surveyId: r.surveyId,
    language: r.language as DsatDetail["language"],
    ces: r.ces,
    fcr: r.fcr,
    submissions: r.submissions,
    categoryId: d.categoryId,
    categoryPath: d.categoryId ? pathTo(d.categoryId, categories) : [],
    controllable: d.controllable,
    rootCause: d.rootCause,
    coachingNote: d.coachingNote,
    actionedBy: d.actionedById && row.actionedByName ? { id: d.actionedById, name: row.actionedByName } : null,
    actionedAt: iso(d.actionedAt),
    qaBy: d.qaById && row.qaByName ? { id: d.qaById, name: row.qaByName } : null,
    qaAt: iso(d.qaAt),
    qaNote: d.qaNote,
    version: d.version,
    allowed: allowedActions(user, d),
    events: events.map((e) => ({ ...e, createdAt: e.createdAt.toISOString() })),
  };
}

// ---------------------------------------------------------------------------
// Work: save a draft, submit as actioned
// ---------------------------------------------------------------------------

/** Explain why a manager can't work this DSAT (or return if they can) */
function assertCanWork(user: AuthUser, dsat: DsatRow): void {
  if (!WORK_ROLES.includes(user.role)) throw new WorkflowError("Your role can't work DSATs", 403);
  if (dsat.status === "withdrawn") throw new WorkflowError("This DSAT was withdrawn (the customer re-submitted a good score)", 409);
  if (dsat.status === "actioned") throw new WorkflowError("This DSAT is already actioned. QA can send it back if it needs changes.", 409);
}

export async function saveDraft(db: Db, id: number, user: AuthUser, scope: Scope, input: SaveDsat): Promise<DsatDetail> {
  const dsat = await loadInScope(db, id, scope);
  assertCanWork(user, dsat);

  const changes: Partial<typeof dsats.$inferInsert> = {};
  const changed: string[] = [];

  if (input.categoryId !== undefined) {
    if (input.categoryId === null) {
      changes.categoryId = null;
      changes.driver = null;
    } else {
      const categories = await loadCategories(db);
      if (!isSelectable(input.categoryId, categories)) throw new WorkflowError("That category doesn't exist or is switched off", 400);
      changes.categoryId = input.categoryId;
      changes.driver = pathTo(input.categoryId, categories)[0]!.code; // the level-1 driver
    }
    changed.push("category");
  }
  if (input.controllable !== undefined) {
    changes.controllable = input.controllable;
    changed.push("controllable");
  }
  if (input.rootCause !== undefined) {
    changes.rootCause = input.rootCause?.trim() || null;
    changed.push("root cause");
  }
  if (input.coachingNote !== undefined) {
    changes.coachingNote = input.coachingNote?.trim() || null;
    changed.push("coaching note");
  }

  const events: { action: string; note?: string }[] = [];
  if (dsat.status === "open") {
    changes.status = "in_review"; // the first save means someone has started on it
    events.push({ action: "started" });
  }
  if (changed.length) events.push({ action: "saved", note: `Changed ${changed.join(", ")}` });

  await updateWithVersion(db, id, input.version, changes, events, user.id);
  return getDetail(db, id, user, scope);
}

export async function submitAction(db: Db, id: number, user: AuthUser, scope: Scope, version: number): Promise<DsatDetail> {
  const dsat = await loadInScope(db, id, scope);
  assertCanWork(user, dsat);

  // Everything a QA reviewer (and M5's reports) will need must be there
  const problems: string[] = [];
  const categories = dsat.categoryId ? await loadCategories(db) : [];
  if (!dsat.categoryId) problems.push("Pick a category");
  else if (!isSelectable(dsat.categoryId, categories)) problems.push("The chosen category was switched off: pick another");
  if (dsat.controllable === null) problems.push("Say whether the agent could have prevented it");
  if ((dsat.rootCause ?? "").length < MIN_ROOT_CAUSE) problems.push(`Write the root cause (at least ${MIN_ROOT_CAUSE} characters)`);
  if ((dsat.coachingNote ?? "").length < MIN_COACHING_NOTE) problems.push(`Write the coaching note (at least ${MIN_COACHING_NOTE} characters)`);
  if (problems.length) throw new WorkflowError("Not ready to submit", 400, problems);

  await updateWithVersion(
    db,
    id,
    version,
    // Back to QA as "pending"; any earlier QA verdict now lives only in the audit trail
    { status: "actioned", actionedById: user.id, actionedAt: new Date(), qaStatus: "pending", qaById: null, qaAt: null, qaNote: null },
    [{ action: "actioned" }],
    user.id,
  );
  return getDetail(db, id, user, scope);
}

// ---------------------------------------------------------------------------
// QA review
// ---------------------------------------------------------------------------

export async function review(db: Db, id: number, user: AuthUser, scope: Scope, input: ReviewDsat): Promise<DsatDetail> {
  const dsat = await loadInScope(db, id, scope);
  if (!REVIEW_ROLES.includes(user.role)) throw new WorkflowError("Your role can't review DSATs", 403);
  if (dsat.status !== "actioned" || dsat.qaStatus !== "pending") throw new WorkflowError("Only actioned DSATs waiting for QA can be reviewed", 409);
  if (dsat.actionedById === user.id) throw new WorkflowError("You can't review your own work: someone else has to", 403);

  const note = input.note?.trim() || null;
  if (input.decision === "return" && (!note || note.length < 5)) {
    throw new WorkflowError("Say what needs changing (at least 5 characters)", 400, ["A note is required when sending a DSAT back"]);
  }

  const decided = { qaById: user.id, qaAt: new Date(), qaNote: note };
  if (input.decision === "approve") {
    // Approved = the coaching is final, so the agent gets it by email (M6).
    // The email is queued in the SAME transaction: no approval without its email, no email without its approval.
    await updateWithVersion(db, id, input.version, { ...decided, qaStatus: "approved" }, [{ action: "qa_approved", note }], user.id, (tx) =>
      queueCoachingEmail(tx, id, user.id),
    );
  } else {
    // Back to the manager's to-do list, with QA's note on top
    await updateWithVersion(db, id, input.version, { ...decided, qaStatus: "returned", status: "in_review" }, [{ action: "qa_returned", note }], user.id);
  }
  return getDetail(db, id, user, scope);
}
