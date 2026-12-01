/**
 * Writing ingested data to the database.
 *
 * The key idea is UPSERT ("insert, or update if it already exists"):
 *   INSERT ... ON CONFLICT (case_id) DO UPDATE ... WHERE <it's really a newer survey>
 * so running the same import twice, re-reading an overlap window, or
 * receiving a resubmission can NEVER create a duplicate case.
 * (v2 needed a separate de-dupe step; here the database guarantees it.)
 */
import type { VendorRoster } from "@csat-pulse/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { agents, dsatEvents, dsats, managers, sites, surveyResponses } from "../db/schema.js";
import { latestPerCase, type AgentLookup, type ResponseRow } from "./mapping.js";

export interface SaveResult {
  inserted: number; // brand-new cases
  updated: number; // existing cases replaced by a newer survey
  unchanged: number; // already stored (e.g. overlap re-read): nothing to do
  newDsats: number; // DSATs created (or re-opened)
  withdrawnDsats: number; // open DSATs whose case is now a good score
}

/** Refresh sites, managers and agents from the vendor roster. */
export async function saveRoster(db: Db, roster: VendorRoster): Promise<void> {
  await db.transaction(async (tx) => {
    // Sites first, then managers, then agents: the order the foreign keys need
    if (roster.sites.length) {
      await tx
        .insert(sites)
        .values(roster.sites.map((s) => ({ code: s.site_code, name: s.name, city: s.city, timezone: s.timezone })))
        .onConflictDoUpdate({
          target: sites.code,
          // "excluded" = the row we just tried to insert
          set: { name: sql`excluded.name`, city: sql`excluded.city`, timezone: sql`excluded.timezone`, updatedAt: sql`now()` },
        });
    }
    if (roster.managers.length) {
      await tx
        .insert(managers)
        .values(roster.managers.map((m) => ({ id: m.manager_id, name: m.name, email: m.email, siteCode: m.site_code })))
        .onConflictDoUpdate({
          target: managers.id,
          set: { name: sql`excluded.name`, email: sql`excluded.email`, siteCode: sql`excluded.site_code`, updatedAt: sql`now()` },
        });
    }
    if (roster.agents.length) {
      await tx
        .insert(agents)
        .values(
          roster.agents.map((a) => ({ id: a.agent_id, name: a.name, email: a.email, siteCode: a.site_code, managerId: a.manager_id })),
        )
        .onConflictDoUpdate({
          target: agents.id,
          set: {
            name: sql`excluded.name`,
            email: sql`excluded.email`,
            siteCode: sql`excluded.site_code`,
            managerId: sql`excluded.manager_id`,
            updatedAt: sql`now()`,
          },
        });
    }
  });
}

/** agent_id -> site + manager, from a roster we just received */
export function lookupFromRoster(roster: VendorRoster): AgentLookup {
  return new Map(roster.agents.map((a) => [a.agent_id, { siteCode: a.site_code, managerId: a.manager_id }]));
}

/** agent_id -> site + manager, from the agents table (CSV import has no fresh roster) */
export async function lookupFromDb(db: Db): Promise<AgentLookup> {
  const rows = await db.select({ id: agents.id, siteCode: agents.siteCode, managerId: agents.managerId }).from(agents);
  return new Map(rows.map((r) => [r.id, { siteCode: r.siteCode, managerId: r.managerId }]));
}

/**
 * Upsert a batch of survey rows and keep the DSAT table in step, all in ONE
 * transaction: either everything in the batch is saved, or nothing is.
 */
export async function saveResponses(db: Db, rows: ResponseRow[]): Promise<SaveResult> {
  const batch = latestPerCase(rows);
  if (batch.length === 0) return { inserted: 0, updated: 0, unchanged: 0, newDsats: 0, withdrawnDsats: 0 };

  return db.transaction(async (tx) => {
    const changed = await tx
      .insert(surveyResponses)
      .values(batch)
      .onConflictDoUpdate({
        target: surveyResponses.caseId,
        set: {
          surveyId: sql`excluded.survey_id`,
          respondedAt: sql`excluded.responded_at`,
          channel: sql`excluded.channel`,
          product: sql`excluded.product`,
          language: sql`excluded.language`,
          agentId: sql`excluded.agent_id`,
          siteCode: sql`excluded.site_code`,
          managerId: sql`excluded.manager_id`,
          csat: sql`excluded.csat`,
          ces: sql`excluded.ces`,
          fcr: sql`excluded.fcr`,
          comment: sql`excluded.comment`,
          isDsat: sql`excluded.is_dsat`,
          source: sql`excluded.source`,
          submissions: sql`${surveyResponses.submissions} + excluded.submissions`,
          updatedAt: sql`now()`,
        },
        // Only overwrite for a DIFFERENT survey that is at least as new.
        // The same survey read again (overlap window) is left alone, and an
        // older resubmission arriving late can't replace a newer one.
        setWhere: sql`excluded.survey_id <> ${surveyResponses.surveyId} and excluded.responded_at >= ${surveyResponses.respondedAt}`,
      })
      // Rows skipped by setWhere are NOT returned. For returned rows,
      // Postgres's hidden xmax column is 0 when the row was freshly inserted.
      .returning({
        caseId: surveyResponses.caseId,
        isDsat: surveyResponses.isDsat,
        managerId: surveyResponses.managerId,
        inserted: sql<boolean>`(xmax = 0)`,
      });

    const inserted = changed.filter((r) => r.inserted).length;

    // DSAT cases -> make sure a DSAT exists (or re-open one that was withdrawn)
    const dsatCases = changed.filter((r) => r.isDsat);
    let newDsats = 0;
    if (dsatCases.length) {
      const created = await tx
        .insert(dsats)
        .values(dsatCases.map((r) => ({ caseId: r.caseId, assignedManagerId: r.managerId })))
        .onConflictDoUpdate({
          target: dsats.caseId,
          set: { status: sql`'open'`, updatedAt: sql`now()`, version: sql`${dsats.version} + 1` },
          setWhere: sql`${dsats.status} = 'withdrawn'`,
        })
        .returning({ id: dsats.id, inserted: sql<boolean>`(xmax = 0)` });
      newDsats = created.length;

      // Audit trail (M4): the system created or re-opened these DSATs
      if (created.length) {
        await tx.insert(dsatEvents).values(
          created.map((d) => ({
            dsatId: d.id,
            userId: null,
            action: d.inserted ? "created" : "reopened",
            note: d.inserted ? "Customer gave CSAT 1-2" : "Customer re-submitted another low score",
          })),
        );
      }
    }

    // Cases that were DSATs but got a good resubmission -> withdraw the open DSAT
    const nowFine = changed.filter((r) => !r.isDsat && !r.inserted).map((r) => r.caseId);
    let withdrawnDsats = 0;
    if (nowFine.length) {
      const withdrawn = await tx
        .update(dsats)
        .set({ status: "withdrawn", updatedAt: new Date(), version: sql`${dsats.version} + 1` })
        .where(and(inArray(dsats.caseId, nowFine), eq(dsats.status, "open")))
        .returning({ id: dsats.id });
      withdrawnDsats = withdrawn.length;
      if (withdrawn.length) {
        await tx.insert(dsatEvents).values(
          withdrawn.map((d) => ({ dsatId: d.id, userId: null, action: "withdrawn", note: "Customer re-submitted with a good score" })),
        );
      }
    }

    return {
      inserted,
      updated: changed.length - inserted,
      unchanged: batch.length - changed.length,
      newDsats,
      withdrawnDsats,
    };
  });
}
