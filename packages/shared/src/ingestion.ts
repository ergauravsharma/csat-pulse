/**
 * Ingestion (M2): what the API reports about pulling surveys from the vendor.
 * The web app's "Data ingestion" card reads these.
 */
import { z } from "zod";

/** poll = the regular job, backfill = re-read a date range, csv = file upload */
export const INGESTION_KINDS = ["poll", "backfill", "csv"] as const;
export const INGESTION_STATUSES = ["running", "succeeded", "failed"] as const;

/** One run of the ingestion job, as stored in the ingestion_runs table. */
export const IngestionRunSchema = z.object({
  id: z.number().int(),
  kind: z.enum(INGESTION_KINDS),
  status: z.enum(INGESTION_STATUSES),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  // The time window that was read (null for CSV uploads)
  since: z.iso.datetime().nullable(),
  until: z.iso.datetime().nullable(),
  // Newest responded_at seen: the next poll starts from here (minus an overlap)
  highWatermark: z.iso.datetime().nullable(),
  pages: z.number().int(),
  fetched: z.number().int(), // rows received from the vendor (or CSV)
  inserted: z.number().int(), // new cases
  updated: z.number().int(), // existing cases changed by a resubmission
  unchanged: z.number().int(), // already stored exactly like this (overlap re-reads)
  rejected: z.number().int(), // rows that failed validation
  newDsats: z.number().int(),
  withdrawnDsats: z.number().int(), // customer resubmitted with a good score
  retries: z.number().int(), // vendor calls that had to be retried
  error: z.string().nullable(),
});
export type IngestionRun = z.infer<typeof IngestionRunSchema>;

/** GET /api/ingestion/status */
export const IngestionStatusSchema = z.object({
  running: z.boolean(),
  scheduleMinutes: z.number().nullable(), // null = automatic polling is off
  lastSuccessAt: z.iso.datetime().nullable(), // last successful poll finished at
  lastRun: IngestionRunSchema.nullable(),
  totals: z.object({
    responses: z.number().int(), // one per support case
    dsats: z.number().int(),
    openDsats: z.number().int(),
  }),
});
export type IngestionStatus = z.infer<typeof IngestionStatusSchema>;
