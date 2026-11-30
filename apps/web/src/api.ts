/**
 * Talking to the API. Every response is checked against the SHARED schema,
 * so if the API ever sends something unexpected we get a clear error here
 * instead of a blank screen somewhere deep in the UI.
 */
import { HealthResponseSchema, type HealthResponse } from "@csat-pulse/shared";

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const res = await fetch("/api/health", { signal });
  if (!res.ok) throw new Error(`API answered ${res.status}`);

  // parse() throws if the body doesn't match the contract
  return HealthResponseSchema.parse(await res.json());
}
