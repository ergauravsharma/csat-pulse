/**
 * Makes fake survey responses that behave like real ones.
 *
 * Purely random scores would give flat, boring dashboards. Real support data
 * has patterns, so the generator builds some in on purpose:
 *   - Weaker agents (low hidden skill) get more DSATs, and more of them are
 *     about knowledge or attitude
 *   - Some sites do better than others (SiteSpec.dsatFactor)
 *   - Email gets slightly more DSATs than chat or phone
 *   - A CloudVault OUTAGE: for 10 days, CloudVault DSATs spike, almost all
 *     "product_issue" (the kind of spike v2's reports had to explain)
 *   - Fewer surveys at weekends
 *   - ~0.5% of surveys are RESUBMISSIONS: same case_id, new survey_id and
 *     new scores. The ingestion job (M2) must keep one row per case
 *
 * Each generated survey carries its hidden "true" DSAT driver, so in M7 we
 * can score how often the AI picks the right category.
 */
import { DSAT_DRIVERS, type DsatDriver, type VendorSurvey } from "@csat-pulse/shared";
import {
  CHANNEL_WEIGHTS,
  DSAT_CLOSERS,
  DSAT_COMMENTS,
  NEUTRAL_COMMENTS,
  POSITIVE_COMMENTS,
  PRODUCTS,
} from "./catalog.js";
import type { Agent, Org } from "./org.js";
import type { Rng } from "./rng.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A survey plus the facts only the generator knows. */
export interface GeneratedSurvey {
  survey: VendorSurvey;
  truth: {
    /** The real root cause if this is a DSAT, else null */
    driver: DsatDriver | null;
    /** True if this reuses the case_id of an earlier survey */
    resubmission: boolean;
  };
}

/** A time window where one product has an outage. */
export interface Incident {
  product: string;
  start: Date;
  end: Date;
}

export interface SurveyFactory {
  /** Make the next survey, submitted at the given time. */
  make(respondedAt: Date): GeneratedSurvey;
  /** The outage built into this data set (for reports and tests). */
  incident: Incident;
}

/** The base chance that any survey is a DSAT, before agent/site/channel effects. */
const BASE_DSAT_RATE = 0.12;
/** How often a survey reuses a recent case_id (customer re-submitted). */
const RESUBMISSION_RATE = 0.005;

export function createSurveyFactory(rng: Rng, org: Org, incident: Incident): SurveyFactory {
  // Running counter -> survey and case IDs that are unique and increase over time
  let sequence = 0;
  // The last few surveys, so a resubmission can reuse one of their cases
  const recent: VendorSurvey[] = [];

  function inIncident(product: string, at: Date): boolean {
    return product === incident.product && at >= incident.start && at < incident.end;
  }

  /** Chance (0..1) that this particular survey is a DSAT. */
  function dsatProbability(agent: Agent, channel: string, product: string, at: Date): number {
    let p = BASE_DSAT_RATE;
    p *= agent.site.dsatFactor;
    p *= Math.exp(-0.45 * agent.skill); // skill +2 -> ~0.4x, skill -2 -> ~2.5x
    if (channel === "email") p *= 1.2;
    if (inIncident(product, at)) p += 0.35; // the outage hits everyone, good agents too
    return Math.min(p, 0.9);
  }

  /** Pick the hidden root cause, weighted by what makes sense for this survey. */
  function pickDriver(agent: Agent, channel: string, product: string, at: Date): DsatDriver {
    if (inIncident(product, at) && rng.chance(0.8)) return "product_issue";

    const weakness = Math.max(0, -agent.skill); // 0 for average/good agents
    const weights: Record<DsatDriver, number> = {
      product_issue: 2,
      policy: 1.5,
      wait_time: channel === "email" ? 2 : 1.2,
      agent_knowledge: 1 + weakness * 1.5,
      agent_soft_skills: 0.6 + weakness,
      transfer: 1,
      billing: product === "Account & Billing" ? 3 : 0.4,
    };
    return rng.weighted(DSAT_DRIVERS.map((d) => [d, weights[d]] as const));
  }

  /** Fill {product}, {agent}, {minutes}, {days}, {count} in a template. */
  function fill(template: string, agent: Agent, product: string): string {
    return template
      .replaceAll("{product}", product)
      .replaceAll("{agent}", agent.firstName)
      .replaceAll("{minutes}", String(rng.int(25, 90)))
      .replaceAll("{days}", String(rng.int(3, 12)))
      .replaceAll("{count}", String(rng.int(3, 5)));
  }

  /** The customer's free-text comment, or null if they left none. */
  function makeComment(csat: number, driver: DsatDriver | null, agent: Agent, product: string): string | null {
    const language = agent.site.language;
    if (driver) {
      if (!rng.chance(0.85)) return null; // unhappy customers usually explain why
      const text = fill(rng.pick(DSAT_COMMENTS[driver][language]), agent, product);
      return language === "en" ? text + rng.pick(DSAT_CLOSERS) : text;
    }
    if (csat === 3) {
      return rng.chance(0.5) ? fill(rng.pick(NEUTRAL_COMMENTS[language]), agent, product) : null;
    }
    return rng.chance(0.35) ? fill(rng.pick(POSITIVE_COMMENTS[language]), agent, product) : null;
  }

  function make(respondedAt: Date): GeneratedSurvey {
    sequence += 1;
    const surveyId = `S-${String(sequence).padStart(7, "0")}`;

    // A resubmission is the SAME support case (same agent, product, channel)
    // with a new survey ID and new scores
    const previous = recent.length > 0 && rng.chance(RESUBMISSION_RATE) ? rng.pick(recent) : null;

    const agent = previous
      ? org.agents.find((a) => a.id === previous.agent_id)!
      : rng.pick(org.agents);
    const product = previous?.product ?? rng.weighted(PRODUCTS);
    const channel = previous?.channel ?? rng.weighted(CHANNEL_WEIGHTS);
    const caseId = previous?.case_id ?? `C-${5_000_000 + sequence}`;

    // Decide DSAT first, then pick scores that agree with that decision
    const isDsatSurvey = rng.chance(dsatProbability(agent, channel, product, respondedAt));
    const driver = isDsatSurvey ? pickDriver(agent, channel, product, respondedAt) : null;

    const csat = isDsatSurvey
      ? rng.weighted([[1, 0.6], [2, 0.4]] as const)
      : rng.weighted([[3, 0.15], [4, 0.3], [5, 0.55]] as const);

    // Effort and first-contact resolution move with satisfaction
    const ces = csat <= 2 ? rng.int(1, 3) : csat === 3 ? rng.int(3, 5) : rng.int(csat, 7);
    const fcr = csat <= 2 ? rng.chance(0.2) : csat === 3 ? rng.chance(0.6) : rng.chance(0.9);

    const survey: VendorSurvey = {
      survey_id: surveyId,
      case_id: caseId,
      responded_at: respondedAt.toISOString(),
      channel,
      product,
      language: agent.site.language,
      agent_id: agent.id,
      scores: { csat, ces, fcr },
      comment: makeComment(csat, driver, agent, product),
    };

    // Remember the last 50 surveys for future resubmissions
    recent.push(survey);
    if (recent.length > 50) recent.shift();

    return { survey, truth: { driver, resubmission: previous !== null } };
  }

  return { make, incident };
}

/**
 * Random times inside [start, end), sorted oldest first.
 * Weekend times are kept only 40% of the time, so weekends are quieter.
 */
export function sampleTimes(rng: Rng, start: Date, end: Date, count: number): Date[] {
  const span = end.getTime() - start.getTime();
  if (span <= 0) throw new Error("sampleTimes: end must be after start");

  const times: Date[] = [];
  while (times.length < count) {
    const t = new Date(start.getTime() + Math.floor(rng.next() * span));
    const weekday = t.getUTCDay(); // 0 = Sunday, 6 = Saturday
    const isWeekend = weekday === 0 || weekday === 6;
    if (isWeekend && !rng.chance(0.4)) continue; // throw most weekend times away
    times.push(t);
  }
  return times.sort((a, b) => a.getTime() - b.getTime());
}

/** The default outage: 10 days of CloudVault trouble, ~70 days before `end`. */
export function defaultIncident(end: Date): Incident {
  const start = new Date(end.getTime() - 70 * DAY_MS);
  return { product: "CloudVault", start, end: new Date(start.getTime() + 10 * DAY_MS) };
}

export { DAY_MS };
