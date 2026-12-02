/**
 * A stand-in for Gemini in tests: no network, no key, no quota.
 * Tests decide what it answers (or how it fails) with `respond`.
 * It records every request, so tests can check what WOULD have been sent to Google.
 */
import type { JsonRequest, JsonResponse, LlmClient } from "../src/ai/llm.js";
import { LlmError } from "../src/ai/llm.js";

export class FakeLlm implements LlmClient {
  readonly model = "fake-gemini";
  readonly requests: JsonRequest[] = [];
  /** Return the model's text answer, or throw an LlmError to simulate a failure */
  respond: (request: JsonRequest) => string = () => {
    throw new LlmError("FakeLlm has no answer set", "error");
  };

  async generateJson(request: JsonRequest): Promise<JsonResponse> {
    this.requests.push(request);
    return { text: this.respond(request), inputTokens: 100, outputTokens: 20 };
  }
}

/** The comments in a suggestion prompt, as the model would read them */
export function promptItems(request: JsonRequest): { id: number; comment: string; product: string }[] {
  return request.prompt
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
}
