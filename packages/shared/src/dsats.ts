/**
 * DSATs: the list (M3), and working them (M4): categories, the detail page,
 * saving, submitting ("actioned") and QA review.
 */
import { z } from "zod";
import { ROLES } from "./roles.js";
import { CHANNELS, LANGUAGES } from "./vendor.js";
import { DSAT_DRIVERS, DSAT_STATUSES } from "./scores.js";

export const QA_STATUSES = ["pending", "approved", "returned"] as const;
export type QaStatus = (typeof QA_STATUSES)[number];

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

export const DsatListItemSchema = z.object({
  id: z.number().int(),
  caseId: z.string(),
  status: z.enum(DSAT_STATUSES),
  qaStatus: z.enum(QA_STATUSES).nullable(),
  driver: z.enum(DSAT_DRIVERS).nullable(), // set once a category is picked
  respondedAt: z.iso.datetime(),
  siteCode: z.string().nullable(),
  managerId: z.string().nullable(),
  managerName: z.string().nullable(),
  agentId: z.string(),
  agentName: z.string().nullable(),
  product: z.string(),
  channel: z.string(),
  csat: z.number().int(),
  comment: z.string().nullable(),
});
export type DsatListItem = z.infer<typeof DsatListItemSchema>;

/** GET /api/dsats */
export const DsatListResponseSchema = z.object({
  items: z.array(DsatListItemSchema),
  total: z.number().int(), // how many match, in this user's scope
  nextCursor: z.string().nullable(),
});
export type DsatListResponse = z.infer<typeof DsatListResponseSchema>;

/** GET /api/dsats/counts: the numbers on the queue's tabs (in your scope) */
export const DsatCountsSchema = z.object({
  todo: z.number().int(), // open + in_review: waiting for the manager
  returned: z.number().int(), // part of todo: QA sent it back
  waitingQa: z.number().int(), // actioned, QA hasn't looked yet
  approved: z.number().int(),
  withdrawn: z.number().int(),
});
export type DsatCounts = z.infer<typeof DsatCountsSchema>;

/** The queue's tabs, each a fixed filter */
export const DSAT_TABS = ["todo", "waitingQa", "approved", "withdrawn"] as const;
export type DsatTab = (typeof DSAT_TABS)[number];

// ---------------------------------------------------------------------------
// Categories: a 3-level tree (driver > reason > sub-reason), EN + JA labels
// ---------------------------------------------------------------------------

export const DsatCategorySchema = z.object({
  id: z.number().int(),
  parentId: z.number().int().nullable(),
  level: z.number().int().min(1).max(3),
  code: z.string(),
  labelEn: z.string(),
  labelJa: z.string(),
  active: z.boolean(),
  sortOrder: z.number().int(),
});
export type DsatCategory = z.infer<typeof DsatCategorySchema>;

export const DsatCategoryListSchema = z.object({ categories: z.array(DsatCategorySchema) });

/** POST /api/dsat-categories (admin): add a reason (level 2) or sub-reason (level 3) */
export const CreateCategorySchema = z.object({
  parentId: z.number().int(),
  labelEn: z.string().trim().min(2).max(80),
  labelJa: z.string().trim().min(1).max(80),
});

/** PATCH /api/dsat-categories/:id (admin) */
export const UpdateCategorySchema = z
  .object({
    labelEn: z.string().trim().min(2).max(80),
    labelJa: z.string().trim().min(1).max(80),
    active: z.boolean(),
    sortOrder: z.number().int().min(0).max(999),
  })
  .partial();

// ---------------------------------------------------------------------------
// Detail + working a DSAT
// ---------------------------------------------------------------------------

export const DsatEventSchema = z.object({
  id: z.number().int(),
  action: z.string(), // started | saved | actioned | qa_approved | qa_returned | ...
  note: z.string().nullable(),
  userName: z.string().nullable(), // null = the system
  createdAt: z.iso.datetime(),
});
export type DsatEvent = z.infer<typeof DsatEventSchema>;

const PersonSchema = z.object({ id: z.number().int(), name: z.string() }).nullable();

/** GET /api/dsats/:id */
export const DsatDetailSchema = DsatListItemSchema.extend({
  // The survey
  surveyId: z.string(),
  language: z.enum(LANGUAGES),
  channel: z.enum(CHANNELS),
  ces: z.number().int(),
  fcr: z.boolean(),
  submissions: z.number().int(),
  // The manager's work
  categoryId: z.number().int().nullable(),
  categoryPath: z.array(DsatCategorySchema), // driver -> reason -> sub-reason
  controllable: z.boolean().nullable(),
  rootCause: z.string().nullable(),
  coachingNote: z.string().nullable(),
  actionedBy: PersonSchema,
  actionedAt: z.iso.datetime().nullable(),
  // QA
  qaBy: PersonSchema,
  qaAt: z.iso.datetime().nullable(),
  qaNote: z.string().nullable(),
  // For saving safely (see "optimistic locking" in the M4 notes)
  version: z.number().int(),
  // What THIS user may do now, decided by the API (the page just shows the right buttons)
  allowed: z.object({ work: z.boolean(), review: z.boolean() }),
  events: z.array(DsatEventSchema),
});
export type DsatDetail = z.infer<typeof DsatDetailSchema>;

/** PATCH /api/dsats/:id: save a draft. Send only what changed, plus the version you loaded. */
export const SaveDsatSchema = z.object({
  version: z.number().int(),
  categoryId: z.number().int().nullable().optional(),
  controllable: z.boolean().nullable().optional(),
  rootCause: z.string().max(2000).nullable().optional(),
  coachingNote: z.string().max(2000).nullable().optional(),
});
export type SaveDsat = z.infer<typeof SaveDsatSchema>;

/** The minimum a manager must write before submitting (the API checks the same numbers) */
export const MIN_ROOT_CAUSE = 10;
export const MIN_COACHING_NOTE = 10;

/** POST /api/dsats/:id/review */
export const ReviewDsatSchema = z.object({
  version: z.number().int(),
  decision: z.enum(["approve", "return"]),
  note: z.string().trim().max(1000).optional(), // required when returning
});
export type ReviewDsat = z.infer<typeof ReviewDsatSchema>;

/** Roles that can do each kind of work (the API also checks scope) */
export const WORK_ROLES: readonly (typeof ROLES)[number][] = ["manager", "site_admin", "admin"];
export const REVIEW_ROLES: readonly (typeof ROLES)[number][] = ["qa", "site_admin", "admin"];
