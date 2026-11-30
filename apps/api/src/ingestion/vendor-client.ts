/**
 * Talks to the survey vendor's API, and survives it misbehaving.
 *
 * Retries on things that usually fix themselves:
 *   - 429 (slow down) and 5xx (server trouble), honouring Retry-After
 *   - network errors and timeouts
 * Does NOT retry things that won't (401 wrong key, 400 bad request):
 * those fail at once with a clear message.
 *
 * Waits grow each time (exponential backoff: ~0.5s, 1s, 2s...) plus a little
 * randomness (jitter) so many clients don't all retry at the same moment.
 * Same lesson as the Gemini 503s on Day 27, applied properly.
 */
import { VendorRosterSchema, VendorSurveySchema, type VendorRoster, type VendorSurvey } from "@csat-pulse/shared";
import { z } from "zod";

export class VendorError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "VendorError";
  }
}

export interface VendorClientOptions {
  baseUrl: string;
  apiKey: string;
  /** Total tries per request, including the first (default 4) */
  maxAttempts?: number;
  /** First backoff wait in ms (default 500) */
  baseDelayMs?: number;
  /** Give up on one request after this long (default 15s) */
  timeoutMs?: number;
  /** Swappable in tests: fake network, instant sleeps */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** A page of responses after checking every row. Bad rows are counted, not fatal. */
export interface CheckedPage {
  surveys: VendorSurvey[];
  rejected: { row: unknown; reason: string }[];
  nextCursor: string | null;
}

// Check the page's outer shape strictly, but each row separately, so one bad
// row from the vendor doesn't throw away the other 499
const LoosePageSchema = z.object({ data: z.array(z.unknown()), next_cursor: z.string().nullable() });

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export class VendorClient {
  /** How many retries this client has made (reported in the run log) */
  retries = 0;

  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: VendorClientOptions) {
    this.maxAttempts = options.maxAttempts ?? 4;
    this.baseDelayMs = options.baseDelayMs ?? 500;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async getRoster(): Promise<VendorRoster> {
    const body = await this.getJson("/v1/roster");
    const roster = VendorRosterSchema.safeParse(body);
    if (!roster.success) throw new VendorError(`Roster has an unexpected shape: ${roster.error.issues[0]?.message}`);
    return roster.data;
  }

  async getResponses(params: { since?: Date; cursor?: string | null; limit?: number }): Promise<CheckedPage> {
    const query = new URLSearchParams();
    if (params.since) query.set("since", params.since.toISOString());
    if (params.cursor) query.set("cursor", params.cursor);
    query.set("limit", String(params.limit ?? 500));

    const page = LoosePageSchema.safeParse(await this.getJson(`/v1/responses?${query}`));
    if (!page.success) throw new VendorError("Responses page has an unexpected shape");

    const surveys: VendorSurvey[] = [];
    const rejected: CheckedPage["rejected"] = [];
    for (const row of page.data.data) {
      const checked = VendorSurveySchema.safeParse(row);
      if (checked.success) surveys.push(checked.data);
      else rejected.push({ row, reason: checked.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
    }
    return { surveys, rejected, nextCursor: page.data.next_cursor };
  }

  /** GET with auth, timeout and retries. Returns the parsed JSON body. */
  private async getJson(path: string): Promise<unknown> {
    const url = new URL(path, this.options.baseUrl);

    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          headers: { Authorization: `Bearer ${this.options.apiKey}`, Accept: "application/json" },
          signal: AbortSignal.timeout(this.timeoutMs), // cancel if the vendor hangs
        });
      } catch (error) {
        // Network error or timeout: worth another try
        if (attempt >= this.maxAttempts) {
          throw new VendorError(`Vendor unreachable at ${url.origin} after ${attempt} attempts: ${(error as Error).message}`);
        }
        await this.backoff(attempt, null);
        continue;
      }

      if (response.ok) return response.json();

      if (response.status === 401 || response.status === 403) {
        throw new VendorError("Vendor rejected the API key: check VENDOR_API_KEY", response.status);
      }
      if (!RETRYABLE_STATUS.has(response.status) || attempt >= this.maxAttempts) {
        throw new VendorError(`Vendor answered ${response.status} for ${url.pathname} (attempt ${attempt})`, response.status);
      }
      await this.backoff(attempt, response.headers.get("retry-after"));
    }
  }

  /** Wait before the next attempt: Retry-After if the vendor sent one, else exponential + jitter. */
  private async backoff(attempt: number, retryAfter: string | null): Promise<void> {
    this.retries += 1;
    const seconds = retryAfter ? Number(retryAfter) : NaN;
    const wait = Number.isFinite(seconds)
      ? seconds * 1000
      : this.baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 250);
    await this.sleep(wait);
  }
}
