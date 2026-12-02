/**
 * Coaching emails (M6) and the fix library (M6): what the API sends to the web app.
 */
import { z } from "zod";
import { DsatCategorySchema } from "./dsats.js";
import { CHANNELS, LANGUAGES } from "./vendor.js";
import { DSAT_DRIVERS } from "./scores.js";

// ---------------------------------------------------------------------------
// Email outbox
// ---------------------------------------------------------------------------

export const EMAIL_STATUSES = ["pending", "sent", "failed"] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

/** After this many failed tries an email is marked failed (an admin can retry it) */
export const MAX_EMAIL_ATTEMPTS = 5;

/** One row in GET /api/emails */
export const EmailListItemSchema = z.object({
  id: z.number().int(),
  kind: z.string(),
  dsatId: z.number().int().nullable(),
  caseId: z.string().nullable(),
  toName: z.string(),
  toEmail: z.string(),
  ccEmail: z.string().nullable(),
  language: z.enum(LANGUAGES),
  subject: z.string(),
  status: z.enum(EMAIL_STATUSES),
  attempts: z.number().int(),
  lastError: z.string().nullable(),
  nextAttemptAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
  sentAt: z.iso.datetime().nullable(),
});
export type EmailListItem = z.infer<typeof EmailListItemSchema>;

export const EmailListResponseSchema = z.object({
  items: z.array(EmailListItemSchema),
  counts: z.object({ pending: z.number().int(), sent: z.number().int(), failed: z.number().int() }),
  nextCursor: z.string().nullable(),
});
export type EmailListResponse = z.infer<typeof EmailListResponseSchema>;

/** GET /api/emails/:id: the full message, to preview it */
export const EmailDetailSchema = EmailListItemSchema.extend({
  textBody: z.string(),
  htmlBody: z.string(),
});
export type EmailDetail = z.infer<typeof EmailDetailSchema>;

// ---------------------------------------------------------------------------
// Fix library: approved coaching, searchable, with nothing personal in it
// ---------------------------------------------------------------------------

export const FixSearchSchema = z.object({
  q: z.string().trim().max(200).optional(),
  categoryId: z.coerce.number().int().positive().optional(), // includes its sub-categories
  driver: z.enum(DSAT_DRIVERS).optional(),
  product: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().optional(),
});
export type FixSearch = z.infer<typeof FixSearchSchema>;

/**
 * One fix. On purpose there is NO agent, manager or customer here: the
 * library is shared across every site, so it carries the lesson, not the people.
 * `dsatId` is only set when the DSAT is inside your own scope (so you can open it).
 */
export const FixSchema = z.object({
  id: z.number().int(), // the DSAT id, used for paging and keys
  dsatId: z.number().int().nullable(),
  categoryPath: z.array(DsatCategorySchema),
  product: z.string(),
  channel: z.enum(CHANNELS),
  siteCode: z.string().nullable(),
  controllable: z.boolean().nullable(),
  rootCause: z.string(),
  coachingNote: z.string(),
  approvedAt: z.iso.datetime(),
});
export type Fix = z.infer<typeof FixSchema>;

export const FixListResponseSchema = z.object({
  items: z.array(FixSchema),
  total: z.number().int(),
  nextCursor: z.string().nullable(),
});
export type FixListResponse = z.infer<typeof FixListResponseSchema>;
