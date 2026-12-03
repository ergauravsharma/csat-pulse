/**
 * Talking to an LLM. The rest of the app only knows this small interface, so
 * tests use a fake, and switching provider later means one new class.
 *
 * Lessons carried over from ai-journey (Day 27), where a Gemini eval run hung
 * and silently burned the day's free quota:
 *   - ALWAYS set a timeout. The SDK's default is to wait forever.
 *   - Do NOT let the SDK retry by itself. Its retry list includes 429 (quota),
 *     and every retried call counts against the 20-a-day free tier. We switch
 *     SDK retries off and retry ourselves, once, only for 503 / timeouts
 *     (ai/service.ts).
 */
import { GoogleGenAI, ThinkingLevel, type HttpOptions } from "@google/genai";

export interface JsonRequest {
  /** Rules for the model: what it is, what to ignore, what to return */
  system: string;
  /** The task + the data */
  prompt: string;
  /** JSON Schema the answer must follow (the API constrains its output to it) */
  jsonSchema: Record<string, unknown>;
}

export interface JsonResponse {
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Tokens the model spent "thinking" before answering (not part of the answer, but they take time) */
  thinkingTokens?: number | null;
}

export interface LlmClient {
  readonly model: string;
  generateJson(request: JsonRequest): Promise<JsonResponse>;
}

/** What went wrong, sorted by what we should do about it */
export type LlmErrorKind = "quota" | "busy" | "timeout" | "error";

export class LlmError extends Error {
  constructor(
    message: string,
    readonly kind: LlmErrorKind,
  ) {
    super(message);
  }
}

/** Turn whatever the SDK threw into one of our 4 kinds */
export function classifyError(err: unknown): LlmError {
  if (err instanceof LlmError) return err;
  const e = err as { status?: number; name?: string; message?: string };
  const message = (e?.message ?? String(err)).slice(0, 300);
  if (e?.status === 429) return new LlmError(`Quota or rate limit reached (429): ${message}`, "quota");
  // 504 DEADLINE_EXCEEDED is OUR time limit: the SDK sends the timeout to Google
  // (X-Server-Timeout header) and Google stops at it. So it's a timeout, not "busy".
  if (e?.status === 504) return new LlmError(`Timed out (504: our time limit, enforced by Google): ${message}`, "timeout");
  if (e?.status === 503 || e?.status === 500 || e?.status === 502) return new LlmError(`Model busy (${e.status}): ${message}`, "busy");
  if (e?.name === "AbortError" || e?.name === "TimeoutError" || /timed? ?out|aborted/i.test(message)) return new LlmError(`Timed out: ${message}`, "timeout");
  return new LlmError(message, "error");
}

/** How much the model "thinks" before answering. More = slower; classification rarely needs much */
export const THINKING_LEVELS = ["minimal", "low", "medium", "high"] as const;
export type ThinkingSetting = (typeof THINKING_LEVELS)[number];

export interface GeminiOptions {
  apiKey: string;
  model: string;
  timeoutMs: number;
  /** Unset = the model's own default. Not every model accepts every level */
  thinking?: ThinkingSetting;
  /** Tests pass a fake fetch to simulate Google's answers, with no network */
  fetch?: HttpOptions["fetch"];
}

const THINKING: Record<ThinkingSetting, ThinkingLevel> = {
  minimal: ThinkingLevel.MINIMAL,
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
};

export class GeminiClient implements LlmClient {
  readonly model: string;
  private readonly ai: GoogleGenAI;

  constructor(private readonly options: GeminiOptions) {
    this.model = options.model;
    this.ai = new GoogleGenAI({
      apiKey: options.apiKey,
      httpOptions: {
        timeout: options.timeoutMs, // milliseconds, per attempt
        retryOptions: { attempts: 1 }, // 1 = no SDK retries (see the note at the top)
        ...(options.fetch ? { fetch: options.fetch } : {}),
      },
    });
  }

  async generateJson(request: JsonRequest): Promise<JsonResponse> {
    try {
      const response = await this.ai.models.generateContent({
        model: this.model,
        contents: request.prompt,
        config: {
          systemInstruction: request.system,
          temperature: 0, // as repeatable as the model allows
          responseMimeType: "application/json",
          responseJsonSchema: request.jsonSchema, // the model can only answer in this shape
          // Thinking makes answers slower; measured with `npm run eval:ai -- --thinking=low`
          ...(this.options.thinking ? { thinkingConfig: { thinkingLevel: THINKING[this.options.thinking] } } : {}),
        },
      });
      const text = response.text;
      if (!text) throw new LlmError("The model returned no text", "error");
      return {
        text,
        inputTokens: response.usageMetadata?.promptTokenCount ?? null,
        outputTokens: response.usageMetadata?.candidatesTokenCount ?? null,
        thinkingTokens: response.usageMetadata?.thoughtsTokenCount ?? null,
      };
    } catch (err) {
      throw classifyError(err);
    }
  }
}
