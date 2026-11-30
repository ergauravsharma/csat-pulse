/**
 * One call that builds a whole data set: org + survey history + a factory
 * to keep making NEW surveys afterwards (the mock vendor uses that to
 * simulate surveys arriving live).
 */
import type { VendorRoster } from "@csat-pulse/shared";
import { buildOrg, toVendorRoster, type Org } from "./org.js";
import { createRng } from "./rng.js";
import {
  createSurveyFactory,
  DAY_MS,
  defaultIncident,
  sampleTimes,
  type GeneratedSurvey,
  type SurveyFactory,
} from "./surveys.js";

export interface DatasetOptions {
  /** Same seed = exactly the same data every time. Default 42. */
  seed?: number;
  /** How many surveys of history to make. Default 5,000. */
  surveys?: number;
  /** How far back the history goes, in months (30 days each). Default 6. */
  months?: number;
  /** When the history ends (usually "now"). Pass a fixed date for repeatable output. */
  end?: Date;
}

export interface Dataset {
  org: Org;
  roster: VendorRoster;
  /** All history surveys, oldest first */
  history: GeneratedSurvey[];
  /** Keeps making surveys after the history, continuing the same IDs and random sequence */
  factory: SurveyFactory;
  start: Date;
  end: Date;
}

export function generateDataset(options: DatasetOptions = {}): Dataset {
  const seed = options.seed ?? 42;
  const count = options.surveys ?? 5000;
  const months = options.months ?? 6;
  const end = options.end ?? new Date();
  const start = new Date(end.getTime() - months * 30 * DAY_MS);

  if (count < 0 || !Number.isInteger(count)) throw new Error("surveys must be a whole number >= 0");
  if (months <= 0) throw new Error("months must be more than 0");

  // ONE random generator for everything, in a fixed order, so the same
  // seed always gives the same org, the same times and the same surveys
  const rng = createRng(seed);
  const org = buildOrg(rng);
  const factory = createSurveyFactory(rng, org, defaultIncident(end));
  const history = sampleTimes(rng, start, end, count).map((t) => factory.make(t));

  return { org, roster: toVendorRoster(org), history, factory, start, end };
}

/** Quick numbers about a data set, for the CLI summary and tests. */
export function summarize(surveys: GeneratedSurvey[]) {
  const total = surveys.length;
  const dsats = surveys.filter((g) => g.truth.driver !== null);

  // Count DSATs per root cause, e.g. { product_issue: 120, billing: 35, ... }
  const byDriver: Record<string, number> = {};
  for (const g of dsats) {
    const driver = g.truth.driver!;
    byDriver[driver] = (byDriver[driver] ?? 0) + 1;
  }

  return {
    total,
    dsats: dsats.length,
    dsatRate: total === 0 ? 0 : dsats.length / total,
    withComment: surveys.filter((g) => g.survey.comment !== null).length,
    resubmissions: surveys.filter((g) => g.truth.resubmission).length,
    byDriver,
  };
}
