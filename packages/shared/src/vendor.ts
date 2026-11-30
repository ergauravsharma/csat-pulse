/**
 * The survey VENDOR's data format (what the mock vendor API sends and what
 * the ingestion job in M2 will read).
 *
 * It deliberately looks like a third-party API, not like our own database:
 * snake_case field names, nested scores, agent IDs instead of names. In real
 * life you never control the vendor's format, so CSAT Pulse maps it into its
 * own model (M2). Same as v1 (vendor API) and v2 (Databricks columns).
 */
import { z } from "zod";
import { CES_MAX, CES_MIN, CSAT_MAX, CSAT_MIN } from "./scores.js";

export const CHANNELS = ["chat", "phone", "email"] as const;
export const LANGUAGES = ["en", "ja"] as const;

/** One survey response, as the vendor sends it. */
export const VendorSurveySchema = z.object({
  survey_id: z.string(), // the vendor's own ID for the survey
  case_id: z.string(), // OUR support case it was about: the key we dedupe on in M2
  responded_at: z.iso.datetime(), // when the customer submitted it (UTC, ISO 8601)
  channel: z.enum(CHANNELS),
  product: z.string(),
  language: z.enum(LANGUAGES),
  agent_id: z.string(), // look up name, site and manager in the roster feed
  scores: z.object({
    csat: z.number().int().min(CSAT_MIN).max(CSAT_MAX),
    ces: z.number().int().min(CES_MIN).max(CES_MAX),
    fcr: z.boolean(), // "Was your issue resolved in this contact?"
  }),
  comment: z.string().nullable(), // free-text feedback; many customers leave none
});
export type VendorSurvey = z.infer<typeof VendorSurveySchema>;

/** One page of results from GET /v1/responses. */
export const VendorResponsesPageSchema = z.object({
  data: z.array(VendorSurveySchema),
  // Pass this back as ?cursor= to get the next page; null = no more pages
  next_cursor: z.string().nullable(),
});
export type VendorResponsesPage = z.infer<typeof VendorResponsesPageSchema>;

/**
 * The roster: which agent works at which site, for which manager.
 * Real companies get this from an HR / workforce-management system,
 * not the survey vendor; the mock vendor serves it too, for simplicity.
 */
export const VendorRosterSchema = z.object({
  sites: z.array(
    z.object({
      site_code: z.string(),
      name: z.string(),
      city: z.string(),
      timezone: z.string(), // IANA name, e.g. "Asia/Tokyo"
    }),
  ),
  managers: z.array(
    z.object({
      manager_id: z.string(),
      name: z.string(),
      email: z.string(),
      site_code: z.string(),
    }),
  ),
  agents: z.array(
    z.object({
      agent_id: z.string(),
      name: z.string(),
      email: z.string(),
      site_code: z.string(),
      manager_id: z.string(),
    }),
  ),
});
export type VendorRoster = z.infer<typeof VendorRosterSchema>;

/**
 * Column order for survey CSV files: what `npm run generate` writes and what
 * the API's CSV upload (POST /api/ingestion/csv) accepts. Scores are flattened.
 */
export const VENDOR_CSV_COLUMNS = [
  "survey_id",
  "case_id",
  "responded_at",
  "channel",
  "product",
  "language",
  "agent_id",
  "csat",
  "ces",
  "fcr",
  "comment",
] as const;
