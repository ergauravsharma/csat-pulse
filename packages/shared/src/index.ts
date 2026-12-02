/**
 * Shared contract between the API and the web app.
 *
 * Why a shared package: in v1/v2 the Angular client and the Node server each
 * had their own idea of what a DSAT looked like, so a renamed field broke the
 * UI silently. Here a zod schema is the single source of truth: the API
 * validates with it, and both sides get the TypeScript type from it.
 */
import { z } from "zod";

// Survey score rules (DSAT threshold, scales, DSAT drivers)
export * from "./scores.js";
// The survey vendor's data format (M1 mock vendor, M2 ingestion)
export * from "./vendor.js";
// Ingestion job status and run history (M2)
export * from "./ingestion.js";

// Roles, logins, and DSAT lists (M3)
export * from "./roles.js";
export * from "./auth.js";
export * from "./dsats.js";
// Reports, fiscal calendar and CSV (M5)
export * from "./reports.js";
export * from "./fiscal.js";
export * from "./csv.js";
// Coaching emails and the fix library (M6)
export * from "./emails.js";
// AI category suggestions and weekly themes (M7)
export * from "./ai.js";

// ---------------------------------------------------------------------------
// Health check (M0): proves web -> API wiring works end to end
// ---------------------------------------------------------------------------

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("csat-pulse-api"),
  version: z.string(),
  // How long the API process has been running, in seconds
  uptimeSeconds: z.number().nonnegative(),
  // Can the API reach its database? (M2)
  database: z.enum(["ok", "down"]),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
