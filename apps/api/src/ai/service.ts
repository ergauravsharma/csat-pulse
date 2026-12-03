/**
 * Every AI call goes through here. One place for:
 *
 *   budget      at most AI_DAILY_CALL_LIMIT requests per day (UTC), counted in
 *               the database so it survives restarts. Over budget = we don't call.
 *   retries     once, only when the model is busy (503) or slow (timeout).
 *               Never on 429: a quota error won't fix itself in 2 seconds, and
 *               retrying it burns more quota.
 *   validation  the answer must parse as JSON AND pass a zod schema. The API
 *               already constrains the shape; we check again because the
 *               model's output is untrusted input like any other.
 *   logging     one ai_calls row per request: status, latency, tokens, error.
 *               (Statuses must match AI_CALL_STATUSES in @csat-pulse/shared.)
 *
 * It never throws for AI problems: callers get { ok: false, reason } and use
 * their non-AI fallback. The app must work the same with AI off.
 */
import { count, gte } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "../db/client.js";
import { aiCalls } from "../db/schema.js";
import { classifyError, type JsonRequest, type LlmClient, type LlmErrorKind } from "./llm.js";

export type AiResult<T> =
  | { ok: true; data: T; model: string }
  | { ok: false; reason: string; kind: LlmErrorKind | "off" | "budget" | "invalid" };

export interface AiServiceOptions {
  dailyLimit: number;
  /** Most DSATs sent in one request (default 10) */
  batchSize?: number;
  /** Tests make retries instant */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

const RETRY_WAIT_MS = 2000;

export class AiService {
  constructor(
    private readonly db: Db,
    /** null = AI is off (no GOOGLE_API_KEY): every call falls back */
    private readonly client: LlmClient | null,
    private readonly options: AiServiceOptions,
  ) {}

  get enabled(): boolean {
    return this.client !== null;
  }

  get model(): string | null {
    return this.client?.model ?? null;
  }

  get dailyLimit(): number {
    return this.options.dailyLimit;
  }

  get batchSize(): number {
    return this.options.batchSize ?? 10;
  }

  /** Requests sent since midnight UTC (every attempt counts, retries included) */
  async callsToday(): Promise<number> {
    const now = this.options.now?.() ?? new Date();
    const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const [row] = await this.db.select({ n: count() }).from(aiCalls).where(gte(aiCalls.createdAt, midnight));
    return row?.n ?? 0;
  }

  async callsLeftToday(): Promise<number | null> {
    if (!this.client) return null;
    return Math.max(0, this.options.dailyLimit - (await this.callsToday()));
  }

  /**
   * Ask for JSON matching `schema`. `items` = how many DSATs this one call covers
   * (logged, to show what batching saves).
   */
  async generate<T>(purpose: string, request: JsonRequest, schema: z.ZodType<T>, opts: { items: number; userId: number | null }): Promise<AiResult<T>> {
    if (!this.client) return { ok: false, kind: "off", reason: "AI is off: no GOOGLE_API_KEY is set" };

    for (let attempt = 1; attempt <= 2; attempt++) {
      // Check the budget before EVERY request, retries included
      if ((await this.callsToday()) >= this.options.dailyLimit) {
        return { ok: false, kind: "budget", reason: `Today's AI budget (${this.options.dailyLimit} calls) is used up. It resets at midnight UTC.` };
      }

      const started = Date.now();
      try {
        const response = await this.client.generateJson(request);
        const latencyMs = Date.now() - started;

        // Untrusted output: must be JSON and must match the schema
        let parsed: unknown;
        try {
          parsed = JSON.parse(response.text);
        } catch {
          await this.log(purpose, "invalid", opts, latencyMs, response, "Not valid JSON");
          return { ok: false, kind: "invalid", reason: "The AI answer wasn't valid JSON" };
        }
        const checked = schema.safeParse(parsed);
        if (!checked.success) {
          const why = checked.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
          await this.log(purpose, "invalid", opts, latencyMs, response, why);
          return { ok: false, kind: "invalid", reason: `The AI answer didn't match the expected shape (${why})` };
        }

        await this.log(purpose, "ok", opts, latencyMs, response, null);
        return { ok: true, data: checked.data, model: this.client.model };
      } catch (err) {
        const e = classifyError(err);
        await this.log(purpose, e.kind, opts, Date.now() - started, null, e.message);
        // Busy or slow: wait a moment and try ONE more time. Anything else: give up now.
        if ((e.kind === "busy" || e.kind === "timeout") && attempt === 1) {
          await (this.options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(RETRY_WAIT_MS);
          continue;
        }
        return { ok: false, kind: e.kind, reason: e.message };
      }
    }
    return { ok: false, kind: "error", reason: "Unreachable" };
  }

  private async log(
    purpose: string,
    status: string,
    opts: { items: number; userId: number | null },
    latencyMs: number,
    response: { inputTokens: number | null; outputTokens: number | null } | null,
    error: string | null,
  ) {
    await this.db.insert(aiCalls).values({
      purpose,
      model: this.client!.model,
      status,
      items: opts.items,
      latencyMs,
      inputTokens: response?.inputTokens ?? null,
      outputTokens: response?.outputTokens ?? null,
      error,
      userId: opts.userId,
    });
  }
}
