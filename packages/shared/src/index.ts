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

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

/**
 * Who can do what. v2 had 10 roles, mostly one per partner site
 * (e.g. a separate QA role per site). v3 keeps the job-based roles and
 * moves "which site" into the user's site_id, so adding a site is a
 * data change, not a code change.
 */
export const ROLES = ["admin", "site_admin", "manager", "qa", "viewer"] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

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
