/**
 * Survey score rules, defined once and used everywhere: the fake data
 * generator, the ingestion job (M2), the DSAT queue (M4) and the reports (M5).
 */

/** CSAT is asked as "How satisfied were you?" on a 1–5 scale. */
export const CSAT_MIN = 1;
export const CSAT_MAX = 5;

/** A survey is a DSAT (dissatisfied) when CSAT is 1 or 2. */
export const DSAT_MAX_SCORE = 2;

/** CES (customer effort) is "How easy was it to get help?": 1 = very hard, 7 = very easy. */
export const CES_MIN = 1;
export const CES_MAX = 7;

/** True if this CSAT score counts as a DSAT and must be reviewed by a manager. */
export function isDsat(csat: number): boolean {
  return csat <= DSAT_MAX_SCORE;
}

/**
 * The root causes a manager can pick for a DSAT (level 1 of the category tree).
 * The generator also uses them as the hidden "true" cause of each fake DSAT,
 * so in M7 we can measure how often the AI suggests the right one.
 */
export const DSAT_DRIVERS = [
  "product_issue", // bug, outage, missing feature
  "policy", // refund / cancellation / plan rules the agent couldn't change
  "wait_time", // long queue or slow replies
  "agent_knowledge", // wrong or incomplete answer
  "agent_soft_skills", // rude, rushed, didn't listen
  "transfer", // bounced between teams
  "billing", // charged wrongly, invoice problems
] as const;
export type DsatDriver = (typeof DSAT_DRIVERS)[number];

/**
 * Where a DSAT is in its life:
 *   open       waiting for the manager (M4 adds in_review / actioned)
 *   withdrawn  the customer re-submitted the survey with a good score
 */
export const DSAT_STATUSES = ["open", "in_review", "actioned", "withdrawn"] as const;
export type DsatStatus = (typeof DSAT_STATUSES)[number];
