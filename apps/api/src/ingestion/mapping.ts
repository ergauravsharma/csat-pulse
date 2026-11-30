/**
 * Turning the vendor's format into ours. Pure functions, no database, so
 * they're easy to test.
 */
import { isDsat, type VendorSurvey } from "@csat-pulse/shared";
import type { surveyResponses } from "../db/schema.js";

export type ResponseRow = typeof surveyResponses.$inferInsert;

/** agent_id -> the site and manager the roster says they belong to */
export type AgentLookup = Map<string, { siteCode: string; managerId: string }>;

/**
 * Vendor survey -> our survey_responses row.
 * The vendor only sends agent_id; site and manager come from the roster.
 * An agent the roster doesn't know yet gets null site/manager (and is counted).
 */
export function toResponseRow(survey: VendorSurvey, agents: AgentLookup, source: "api" | "csv"): ResponseRow {
  const agent = agents.get(survey.agent_id);
  return {
    caseId: survey.case_id,
    surveyId: survey.survey_id,
    respondedAt: new Date(survey.responded_at),
    channel: survey.channel,
    product: survey.product,
    language: survey.language,
    agentId: survey.agent_id,
    siteCode: agent?.siteCode ?? null,
    managerId: agent?.managerId ?? null,
    csat: survey.scores.csat,
    ces: survey.scores.ces,
    fcr: survey.scores.fcr,
    comment: survey.comment,
    isDsat: isDsat(survey.scores.csat),
    submissions: 1,
    source,
  };
}

/**
 * Keep ONE row per case within a batch: the newest survey wins.
 *
 * Postgres refuses to update the same row twice in one INSERT ... ON CONFLICT
 * statement, so if a page holds a case twice (a quick resubmission) we merge
 * them first. `submissions` counts how many distinct surveys were merged, so
 * the total stays right. A Map gives one entry per case_id in a single pass.
 */
export function latestPerCase(rows: ResponseRow[]): ResponseRow[] {
  const byCase = new Map<string, ResponseRow>();
  // Every survey ID already counted for each case, so a repeat of ANY earlier
  // survey (not just the current newest) isn't counted as a new submission
  const seen = new Map<string, Set<string>>();

  for (const row of rows) {
    const ids = seen.get(row.caseId) ?? new Set<string>();
    if (ids.has(row.surveyId)) continue; // same survey twice: ignore
    ids.add(row.surveyId);
    seen.set(row.caseId, ids);

    const existing = byCase.get(row.caseId);
    if (!existing) {
      byCase.set(row.caseId, row);
      continue;
    }
    const newer = isNewer(row, existing) ? row : existing;
    byCase.set(row.caseId, { ...newer, submissions: ids.size });
  }
  return [...byCase.values()];
}

/** Newer = later responded_at; same time -> higher survey_id */
function isNewer(a: ResponseRow, b: ResponseRow): boolean {
  const ta = a.respondedAt.getTime();
  const tb = b.respondedAt.getTime();
  return ta !== tb ? ta > tb : a.surveyId > b.surveyId;
}
