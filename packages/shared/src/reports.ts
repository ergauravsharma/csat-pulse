/**
 * Reports (M5): what the dashboards ask for and get back.
 *
 * Definitions (the same everywhere):
 *   CSAT %   share of surveys scoring 4 or 5 ("top-2 box")
 *   DSAT %   share scoring 1 or 2
 *   CES      average effort score, 1 (very hard) to 7 (very easy)
 *   FCR %    share where the customer said the issue was solved in that contact
 * Rates are null when there are no surveys (never a misleading 0%).
 */
import { z } from "zod";
import { CHANNELS } from "./vendor.js";
import { DSAT_DRIVERS } from "./scores.js";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");

/** Query filters shared by every report endpoint (all optional) */
export const ReportFiltersSchema = z.object({
  from: Day.optional(), // first day included
  to: Day.optional(), // last day included
  product: z.string().max(80).optional(),
  channel: z.enum(CHANNELS).optional(),
  siteCode: z.string().max(10).optional(), // narrows WITHIN your scope
  managerId: z.string().max(40).optional(),
});
export type ReportFilters = z.infer<typeof ReportFiltersSchema>;

export const REPORT_GRAINS = ["week", "month", "quarter"] as const;
export type ReportGrain = (typeof REPORT_GRAINS)[number];

export const BREAKDOWN_DIMENSIONS = ["site", "manager", "agent", "product", "channel"] as const;
export type BreakdownDimension = (typeof BREAKDOWN_DIMENSIONS)[number];

/** The core numbers for any slice of surveys */
export const MetricsSchema = z.object({
  responses: z.number().int(),
  dsats: z.number().int(),
  csatPct: z.number().nullable(), // 0..1
  dsatPct: z.number().nullable(),
  avgCes: z.number().nullable(), // 1..7
  fcrPct: z.number().nullable(),
});
export type Metrics = z.infer<typeof MetricsSchema>;

/** GET /api/reports/summary: this period and the same-length period before it */
export const SummarySchema = z.object({
  from: Day,
  to: Day,
  current: MetricsSchema,
  previous: MetricsSchema.extend({ from: Day, to: Day }),
});
export type Summary = z.infer<typeof SummarySchema>;

/** GET /api/reports/trend */
export const TrendSchema = z.object({
  grain: z.enum(REPORT_GRAINS),
  points: z.array(MetricsSchema.extend({ period: Day, label: z.string() })), // period = first day
});
export type Trend = z.infer<typeof TrendSchema>;

/** GET /api/reports/breakdown?by=... */
export const BreakdownSchema = z.object({
  by: z.enum(BREAKDOWN_DIMENSIONS),
  rows: z.array(MetricsSchema.extend({ key: z.string(), label: z.string() })),
});
export type Breakdown = z.infer<typeof BreakdownSchema>;

/** GET /api/reports/drivers: why customers were unhappy (from the managers' analysis) */
export const DriversSchema = z.object({
  categorised: z.number().int(), // DSATs with a driver picked
  uncategorised: z.number().int(), // not analysed yet
  rows: z.array(
    z.object({
      driver: z.enum(DSAT_DRIVERS),
      count: z.number().int(),
      controllablePct: z.number().nullable(), // share the manager marked agent-controllable
    }),
  ),
});
export type Drivers = z.infer<typeof DriversSchema>;

/** GET /api/reports/workflow: how the DSAT work is going */
export const WorkflowStatsSchema = z.object({
  total: z.number().int(),
  open: z.number().int(),
  inProgress: z.number().int(),
  waitingQa: z.number().int(),
  approved: z.number().int(),
  withdrawn: z.number().int(),
  // Median hours from the DSAT appearing to the manager submitting it
  medianHoursToSubmit: z.number().nullable(),
  // Share of QA decisions that were "send back"
  qaReturnRate: z.number().nullable(),
});
export type WorkflowStats = z.infer<typeof WorkflowStatsSchema>;

/** GET /api/reports/meta: what the filters can offer, within your scope */
export const ReportMetaSchema = z.object({
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  firstDay: Day.nullable(), // oldest survey you can see
  lastDay: Day.nullable(), // newest
  products: z.array(z.string()),
  channels: z.array(z.enum(CHANNELS)),
  sites: z.array(z.object({ code: z.string(), name: z.string() })),
  managers: z.array(z.object({ id: z.string(), name: z.string(), siteCode: z.string() })),
});
export type ReportMeta = z.infer<typeof ReportMetaSchema>;

/** Below this many surveys, a rate is shown with a "small sample" warning */
export const MIN_SAMPLE = 20;
