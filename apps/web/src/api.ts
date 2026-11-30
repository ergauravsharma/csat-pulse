/**
 * Talking to the API. Every response is checked against the SHARED schema,
 * so if the API ever sends something unexpected we get a clear error here
 * instead of a blank screen somewhere deep in the UI.
 */
import {
  HealthResponseSchema,
  IngestionRunSchema,
  IngestionStatusSchema,
  type HealthResponse,
  type IngestionRun,
  type IngestionStatus,
} from "@csat-pulse/shared";
import { z } from "zod";

async function getJson(path: string, signal?: AbortSignal): Promise<unknown> {
  const res = await fetch(path, { signal });
  if (!res.ok) throw new Error(`API answered ${res.status}`);
  return res.json();
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  // parse() throws if the body doesn't match the contract
  return HealthResponseSchema.parse(await getJson("/api/health", signal));
}

export async function fetchIngestionStatus(signal?: AbortSignal): Promise<IngestionStatus> {
  return IngestionStatusSchema.parse(await getJson("/api/ingestion/status", signal));
}

const RunsSchema = z.object({ runs: z.array(IngestionRunSchema) });

export async function fetchRecentRuns(limit: number, signal?: AbortSignal): Promise<IngestionRun[]> {
  return RunsSchema.parse(await getJson(`/api/ingestion/runs?limit=${limit}`, signal)).runs;
}
