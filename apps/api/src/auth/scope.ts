/**
 * WHO MAY SEE WHAT: the heart of M3.
 *
 * Every query that reads survey data adds the condition from
 * `responsesInScope(scope)`. It's decided in ONE place, from the user's
 * role, never from anything the browser sends, so "change site=MNL to
 * site=LIS in the URL" can't work.
 *
 *   admin                        -> all sites
 *   site_admin, qa, viewer       -> their whole site
 *   manager                      -> their own team at their site
 *   anything incomplete          -> nothing (a manager login with no team, a
 *                                   site role with no site: fail closed)
 */
import type { AuthUser } from "@csat-pulse/shared";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { surveyResponses } from "../db/schema.js";

export type Scope =
  | { kind: "all" }
  | { kind: "site"; siteCode: string }
  | { kind: "team"; siteCode: string; managerId: string }
  | { kind: "none" };

export function scopeFor(user: Pick<AuthUser, "role" | "siteCode" | "managerId">): Scope {
  if (user.role === "admin") return { kind: "all" };
  if (!user.siteCode) return { kind: "none" };
  if (user.role === "manager") {
    return user.managerId ? { kind: "team", siteCode: user.siteCode, managerId: user.managerId } : { kind: "none" };
  }
  return { kind: "site", siteCode: user.siteCode };
}

/** Human wording for the header, e.g. "All sites", "Site MNL", "Your team at MNL" */
export function describeScope(scope: Scope): string {
  switch (scope.kind) {
    case "all":
      return "All sites";
    case "site":
      return `Site ${scope.siteCode}`;
    case "team":
      return `Your team at ${scope.siteCode}`;
    case "none":
      return "No data access: ask an admin to set your site";
  }
}

/**
 * The WHERE condition limiting survey_responses to this scope.
 * Returns undefined for "all" (no filter). "none" matches no rows at all.
 * Responses with an unknown agent (site_code null) are therefore admin-only.
 */
export function responsesInScope(scope: Scope): SQL | undefined {
  switch (scope.kind) {
    case "all":
      return undefined;
    case "site":
      return eq(surveyResponses.siteCode, scope.siteCode);
    case "team":
      return and(eq(surveyResponses.siteCode, scope.siteCode), eq(surveyResponses.managerId, scope.managerId));
    case "none":
      return sql`false`;
  }
}
