/**
 * Talking to the API. Every response is checked against the SHARED schema,
 * so if the API ever sends something unexpected we get a clear error here
 * instead of a blank screen somewhere deep in the UI.
 *
 * The session cookie travels automatically: the browser sends it with every
 * same-origin request (the Vite proxy makes /api same-origin), and because
 * it's httpOnly this code can't read it, which is the point.
 */
import {
  DemoAccountsSchema,
  DsatCategoryListSchema,
  DsatCategorySchema,
  DsatCountsSchema,
  DsatDetailSchema,
  DsatListResponseSchema,
  BreakdownSchema,
  DriversSchema,
  ReportMetaSchema,
  SummarySchema,
  TrendSchema,
  WorkflowStatsSchema,
  HealthResponseSchema,
  IngestionRunSchema,
  IngestionStatusSchema,
  MeResponseSchema,
  EmailDetailSchema,
  EmailListResponseSchema,
  FixListResponseSchema,
  AiStatsSchema,
  AskSuggestionsResultSchema,
  DsatSuggestionsSchema,
  ThemesResponseSchema,
  type AiStats,
  type AskSuggestions,
  type AskSuggestionsResult,
  type DsatSuggestions,
  type ThemesResponse,
  type EmailDetail,
  type EmailListResponse,
  type EmailStatus,
  type FixListResponse,
  type DemoAccounts,
  type DsatCategory,
  type DsatCounts,
  type DsatDetail,
  type DsatListResponse,
  type DsatTab,
  type Breakdown,
  type BreakdownDimension,
  type Drivers,
  type ReportFilters,
  type ReportGrain,
  type ReportMeta,
  type Summary,
  type Trend,
  type WorkflowStats,
  type ReviewDsat,
  type SaveDsat,
  type HealthResponse,
  type IngestionRun,
  type IngestionStatus,
  type MeResponse,
} from "@csat-pulse/shared";
import { z } from "zod";

/**
 * An error that remembers the HTTP status (so callers can react to 401 or
 * 409) and any list of details the API sent (e.g. what's missing before submit).
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

/** Listeners told when ANY call comes back 401 (the session ended): the app shows the login page */
const signedOutListeners = new Set<() => void>();
export function onSignedOut(listener: () => void): () => void {
  signedOutListeners.add(listener);
  return () => signedOutListeners.delete(listener);
}

async function call(path: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...init.headers },
  });
  if (res.status === 204) return null;

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    // /auth/me and /auth/login answering 401 is normal ("not signed in" / "wrong password")
    if (res.status === 401 && !path.startsWith("/api/auth/")) signedOutListeners.forEach((l) => l());
    const { error, details } = body as { error?: string; details?: string[] };
    throw new ApiError(error ?? `API answered ${res.status}`, res.status, details ?? []);
  }
  return body;
}

// --- Health + ingestion ------------------------------------------------------

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  // parse() throws if the body doesn't match the contract
  return HealthResponseSchema.parse(await call("/api/health", { signal }));
}

export async function fetchIngestionStatus(signal?: AbortSignal): Promise<IngestionStatus> {
  return IngestionStatusSchema.parse(await call("/api/ingestion/status", { signal }));
}

const RunsSchema = z.object({ runs: z.array(IngestionRunSchema) });

export async function fetchRecentRuns(limit: number, signal?: AbortSignal): Promise<IngestionRun[]> {
  return RunsSchema.parse(await call(`/api/ingestion/runs?limit=${limit}`, { signal })).runs;
}

/** Admins only: poll the vendor right now */
export async function runIngestionNow(): Promise<IngestionRun> {
  // A failed run comes back as 502 with the run in the body; show its error either way
  const res = await fetch("/api/ingestion/run", { method: "POST" });
  const body = await res.json().catch(() => ({}));
  if (body?.run) return IngestionRunSchema.parse(body.run);
  throw new ApiError(body?.error ?? `API answered ${res.status}`, res.status);
}

// --- Auth ---------------------------------------------------------------------

export async function fetchMe(): Promise<MeResponse | null> {
  try {
    return MeResponseSchema.parse(await call("/api/auth/me"));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null; // simply not signed in
    throw error;
  }
}

export async function login(email: string, password: string): Promise<MeResponse> {
  return MeResponseSchema.parse(await call("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }));
}

export async function logout(): Promise<void> {
  await call("/api/auth/logout", { method: "POST" });
}

/** Demo logins for the login page, or null if they're switched off */
export async function fetchDemoAccounts(): Promise<DemoAccounts | null> {
  try {
    return DemoAccountsSchema.parse(await call("/api/auth/demo-accounts"));
  } catch {
    return null;
  }
}

// --- DSATs ---------------------------------------------------------------------

export interface DsatListParams {
  tab?: DsatTab;
  status?: string;
  driver?: string;
  sort?: "newest" | "oldest";
  limit?: number;
  cursor?: string | null;
}

export async function fetchDsats(params: DsatListParams, signal?: AbortSignal): Promise<DsatListResponse> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  }
  if (!query.has("limit")) query.set("limit", "10");
  return DsatListResponseSchema.parse(await call(`/api/dsats?${query}`, { signal }));
}

export async function fetchDsatCounts(signal?: AbortSignal): Promise<DsatCounts> {
  return DsatCountsSchema.parse(await call("/api/dsats/counts", { signal }));
}

export async function fetchDsat(id: number, signal?: AbortSignal): Promise<DsatDetail> {
  return DsatDetailSchema.parse(await call(`/api/dsats/${id}`, { signal }));
}

export async function saveDsat(id: number, body: SaveDsat): Promise<DsatDetail> {
  return DsatDetailSchema.parse(await call(`/api/dsats/${id}`, { method: "PATCH", body: JSON.stringify(body) }));
}

export async function submitDsat(id: number, version: number): Promise<DsatDetail> {
  return DsatDetailSchema.parse(await call(`/api/dsats/${id}/action`, { method: "POST", body: JSON.stringify({ version }) }));
}

export async function reviewDsat(id: number, body: ReviewDsat): Promise<DsatDetail> {
  return DsatDetailSchema.parse(await call(`/api/dsats/${id}/review`, { method: "POST", body: JSON.stringify(body) }));
}

// --- Categories -----------------------------------------------------------------

export async function fetchCategories(all = false): Promise<DsatCategory[]> {
  return DsatCategoryListSchema.parse(await call(`/api/dsat-categories${all ? "?all=true" : ""}`)).categories;
}

export async function createCategory(body: { parentId: number; labelEn: string; labelJa: string }): Promise<DsatCategory> {
  return DsatCategorySchema.parse(await call("/api/dsat-categories", { method: "POST", body: JSON.stringify(body) }));
}

export async function updateCategory(
  id: number,
  body: Partial<Pick<DsatCategory, "labelEn" | "labelJa" | "active" | "sortOrder">>,
): Promise<DsatCategory> {
  return DsatCategorySchema.parse(await call(`/api/dsat-categories/${id}`, { method: "PATCH", body: JSON.stringify(body) }));
}

// --- Reports (M5) -------------------------------------------------------------------

/** ?from=...&to=...&product=... (empty values left out) */
function reportQuery(filters: ReportFilters, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams(extra);
  for (const [k, v] of Object.entries(filters)) if (v) q.set(k, String(v));
  return q.toString();
}

export async function fetchReportMeta(signal?: AbortSignal): Promise<ReportMeta> {
  return ReportMetaSchema.parse(await call("/api/reports/meta", { signal }));
}

export async function fetchSummary(f: ReportFilters, signal?: AbortSignal): Promise<Summary> {
  return SummarySchema.parse(await call(`/api/reports/summary?${reportQuery(f)}`, { signal }));
}

export async function fetchTrend(f: ReportFilters, grain: ReportGrain, signal?: AbortSignal): Promise<Trend> {
  return TrendSchema.parse(await call(`/api/reports/trend?${reportQuery(f, { grain })}`, { signal }));
}

export async function fetchBreakdown(f: ReportFilters, by: BreakdownDimension, signal?: AbortSignal): Promise<Breakdown> {
  return BreakdownSchema.parse(await call(`/api/reports/breakdown?${reportQuery(f, { by })}`, { signal }));
}

export async function fetchDrivers(f: ReportFilters, signal?: AbortSignal): Promise<Drivers> {
  return DriversSchema.parse(await call(`/api/reports/drivers?${reportQuery(f)}`, { signal }));
}

export async function fetchWorkflow(f: ReportFilters, signal?: AbortSignal): Promise<WorkflowStats> {
  return WorkflowStatsSchema.parse(await call(`/api/reports/workflow?${reportQuery(f)}`, { signal }));
}

/** A link the browser downloads (the session cookie goes with it automatically) */
export function exportUrl(type: "responses" | "dsats", f: ReportFilters): string {
  return `/api/reports/export.csv?${reportQuery(f, { type })}`;
}

// --- Fix library + coaching emails (M6) -------------------------------------------

export interface FixParams {
  q?: string;
  categoryId?: number;
  driver?: string;
  limit?: number;
  cursor?: string | null;
}

export async function fetchFixes(params: FixParams, signal?: AbortSignal): Promise<FixListResponse> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  }
  return FixListResponseSchema.parse(await call(`/api/fixes?${query}`, { signal }));
}

export async function fetchEmails(status: EmailStatus | null, cursor?: string | null, signal?: AbortSignal): Promise<EmailListResponse> {
  const query = new URLSearchParams({ limit: "25" });
  if (status) query.set("status", status);
  if (cursor) query.set("cursor", cursor);
  return EmailListResponseSchema.parse(await call(`/api/emails?${query}`, { signal }));
}

export async function fetchEmail(id: number, signal?: AbortSignal): Promise<EmailDetail> {
  return EmailDetailSchema.parse(await call(`/api/emails/${id}`, { signal }));
}

export async function retryEmail(id: number): Promise<void> {
  await call(`/api/emails/${id}/retry`, { method: "POST" });
}

export async function sendEmailsNow(): Promise<{ transport: string; sent: number; retrying: number; failed: number }> {
  return (await call("/api/emails/send-now", { method: "POST" })) as { transport: string; sent: number; retrying: number; failed: number };
}

// --- AI (M7) -----------------------------------------------------------------------

export async function fetchSuggestions(dsatId: number, signal?: AbortSignal): Promise<DsatSuggestions> {
  return DsatSuggestionsSchema.parse(await call(`/api/ai/suggestions/${dsatId}`, { signal }));
}

export async function askSuggestions(body: AskSuggestions): Promise<AskSuggestionsResult> {
  return AskSuggestionsResultSchema.parse(await call("/api/ai/suggestions", { method: "POST", body: JSON.stringify(body) }));
}

export async function fetchThemes(week: string | null, siteCode: string | null, signal?: AbortSignal): Promise<ThemesResponse> {
  const q = new URLSearchParams();
  if (week) q.set("week", week);
  if (siteCode) q.set("siteCode", siteCode);
  return ThemesResponseSchema.parse(await call(`/api/ai/themes?${q}`, { signal }));
}

export async function generateThemes(week: string | null, siteCode: string | null): Promise<ThemesResponse> {
  return ThemesResponseSchema.parse(
    await call("/api/ai/themes", { method: "POST", body: JSON.stringify({ week: week ?? undefined, siteCode: siteCode ?? undefined }) }),
  );
}

export async function fetchAiStats(signal?: AbortSignal): Promise<AiStats> {
  return AiStatsSchema.parse(await call("/api/ai/stats", { signal }));
}
