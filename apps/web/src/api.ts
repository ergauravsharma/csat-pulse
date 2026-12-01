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
  DsatListResponseSchema,
  HealthResponseSchema,
  IngestionRunSchema,
  IngestionStatusSchema,
  MeResponseSchema,
  type DemoAccounts,
  type DsatListResponse,
  type HealthResponse,
  type IngestionRun,
  type IngestionStatus,
  type MeResponse,
} from "@csat-pulse/shared";
import { z } from "zod";

/** An error that remembers the HTTP status, so callers can react to 401 (signed out) */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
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
    throw new ApiError((body as { error?: string }).error ?? `API answered ${res.status}`, res.status);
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

// --- DSATs --------------------------------------------------------------------

export async function fetchDsats(params: { status?: string; limit?: number }, signal?: AbortSignal): Promise<DsatListResponse> {
  const query = new URLSearchParams();
  if (params.status) query.set("status", params.status);
  query.set("limit", String(params.limit ?? 10));
  return DsatListResponseSchema.parse(await call(`/api/dsats?${query}`, { signal }));
}
