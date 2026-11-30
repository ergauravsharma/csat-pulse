/**
 * DSAT list items (M3: read-only, scoped to what the user may see).
 * M4 turns this into the manager's working queue.
 */
import { z } from "zod";
import { DSAT_STATUSES } from "./scores.js";

export const DsatListItemSchema = z.object({
  id: z.number().int(),
  caseId: z.string(),
  status: z.enum(DSAT_STATUSES),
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
