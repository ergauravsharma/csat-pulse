/**
 * Scoring the suggestions against the golden set (golden.ts). Used by the
 * `npm run eval:ai` script (rules + real Gemini) and by a CI test (rules only).
 *
 * The score is DRIVER accuracy (the answer key knows the true driver, not the
 * reason), reported separately for the "generated" and "realistic" parts,
 * plus a confusion list so you can see WHICH drivers get mixed up.
 */
import { DSAT_DRIVERS, type DsatCategory, type DsatDriver } from "@csat-pulse/shared";
import { DEFAULT_CATEGORIES } from "../dsats/categories.js";
import type { GoldenItem, GoldenPart } from "./golden.js";
import { classifyError, type LlmClient } from "./llm.js";
import { classifyWithRules } from "./rules.js";
import { buildSuggestRequest, redactNames, SuggestAnswerSchema } from "./suggest.js";

/** id -> predicted driver (null = no suggestion) */
export type Predictions = Map<number, DsatDriver | null>;

export interface PartScore {
  total: number;
  correct: number;
  noAnswer: number;
  /** correct / total: what a user experiences (no answer counts as wrong) */
  accuracy: number;
  /** correct / answered: how good the answers it DID give were */
  answeredAccuracy: number | null;
}

export interface EvalReport {
  source: string;
  overall: PartScore;
  parts: Record<GoldenPart, PartScore>;
  /** "true -> predicted" for every miss */
  misses: { id: number; part: GoldenPart; trueDriver: DsatDriver; predicted: DsatDriver | null; comment: string }[];
}

export function score(source: string, items: GoldenItem[], predictions: Predictions): EvalReport {
  const scorePart = (list: GoldenItem[]): PartScore => {
    const correct = list.filter((i) => predictions.get(i.id) === i.trueDriver).length;
    const noAnswer = list.filter((i) => !predictions.get(i.id)).length;
    const answered = list.length - noAnswer;
    return { total: list.length, correct, noAnswer, accuracy: list.length ? round(correct / list.length) : 0, answeredAccuracy: answered ? round(correct / answered) : null };
  };
  return {
    source,
    overall: scorePart(items),
    parts: { generated: scorePart(items.filter((i) => i.part === "generated")), realistic: scorePart(items.filter((i) => i.part === "realistic")) },
    misses: items
      .filter((i) => predictions.get(i.id) !== i.trueDriver)
      .map((i) => ({ id: i.id, part: i.part, trueDriver: i.trueDriver, predicted: predictions.get(i.id) ?? null, comment: i.comment })),
  };
}

const round = (x: number) => Math.round(x * 1000) / 1000;

export function predictWithRules(items: GoldenItem[]): Predictions {
  return new Map(items.map((i) => [i.id, classifyWithRules(i.comment)?.driver ?? null]));
}

/** The default category tree, in memory (no database needed for the eval) */
export function defaultCategoryList(): DsatCategory[] {
  const list: DsatCategory[] = [];
  const add = (seed: { code: string; en: string; ja: string; children?: unknown[] }, parentId: number | null, level: number, sortOrder: number) => {
    const id = list.length + 1;
    list.push({ id, parentId, level, code: seed.code, labelEn: seed.en, labelJa: seed.ja, active: true, sortOrder });
    for (const [i, child] of ((seed.children ?? []) as (typeof seed)[]).entries()) add(child, id, level + 1, i);
  };
  for (const [i, driver] of DSAT_DRIVERS.entries()) add(DEFAULT_CATEGORIES[driver], null, 1, i);
  return list;
}

/**
 * Ask the model, in batches (fewer calls = less quota). Exactly the same prompt
 * and checks as the app uses (suggest.ts); pass the app's AI_BATCH_SIZE so the
 * speed is the app's too. A failed batch is NOT retried here: it's reported,
 * and its comments count as "no answer".
 * Returns the predictions plus what each call cost.
 */
export async function predictWithModel(client: LlmClient, items: GoldenItem[], batchSize = 10) {
  const categories = defaultCategoryList();
  const driverOf = new Map<string, DsatDriver>();
  for (const c of categories) {
    if (c.level === 2) driverOf.set(c.code, categories.find((p) => p.id === c.parentId)!.code as DsatDriver);
  }

  const predictions: Predictions = new Map();
  const calls: { items: number; ms: number; inputTokens: number | null; outputTokens: number | null; thinkingTokens: number | null; error: string | null }[] = [];
  // Circuit breaker: two "busy"/"quota" refusals in a row means the rest would be
  // refused too. Stop asking (saves requests and time); the rest count as "no answer".
  let refusedInARow = 0;
  for (let start = 0; start < items.length; start += batchSize) {
    const batch = items.slice(start, start + batchSize);
    if (refusedInARow >= 2) {
      calls.push({ items: batch.length, ms: 0, inputTokens: null, outputTokens: null, thinkingTokens: null, error: "Not sent: the model refused the last 2 requests" });
      continue;
    }
    const { request, codes } = buildSuggestRequest(
      batch.map((i) => ({ id: i.id, comment: redactNames(i.comment, [i.agentName]), product: i.product, channel: i.channel, language: i.language })),
      categories,
    );
    const began = Date.now();
    try {
      const response = await client.generateJson(request);
      const answer = SuggestAnswerSchema.parse(JSON.parse(response.text));
      for (const r of answer.results) {
        if (codes.includes(r.category)) predictions.set(r.id, driverOf.get(r.category) ?? null);
        else predictions.set(r.id, null); // "unknown", or a code we don't have
      }
      calls.push({
        items: batch.length,
        ms: Date.now() - began,
        inputTokens: response.inputTokens,
        outputTokens: response.outputTokens,
        thinkingTokens: response.thinkingTokens ?? null,
        error: null,
      });
      refusedInARow = 0;
    } catch (err) {
      // A failed batch counts as "no answer" for its items
      const e = classifyError(err);
      refusedInARow = e.kind === "busy" || e.kind === "quota" ? refusedInARow + 1 : 0;
      calls.push({ items: batch.length, ms: Date.now() - began, inputTokens: null, outputTokens: null, thinkingTokens: null, error: e.message });
    }
  }
  return { predictions, calls };
}

/**
 * Regression gate (as in ai-journey Day 29): a score may not drop more than
 * `tolerance` below its baseline. Small wobbles are allowed (models aren't
 * perfectly repeatable), real drops fail.
 */
export function findRegressions(report: EvalReport, baseline: Record<string, number> | undefined, tolerance = 0.02): string[] {
  if (!baseline) return [];
  const now: Record<string, number> = {
    overall: report.overall.accuracy,
    generated: report.parts.generated.accuracy,
    realistic: report.parts.realistic.accuracy,
  };
  return Object.entries(baseline)
    .filter(([key, before]) => key in now && now[key]! < before - tolerance)
    .map(([key, before]) => `${report.source} ${key}: ${now[key]} is below the baseline ${before} (tolerance ${tolerance})`);
}
