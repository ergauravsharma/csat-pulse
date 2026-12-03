/**
 * AI features (M7): DSAT category suggestions and weekly themes.
 *
 * Two sources everywhere:
 *   rules   keyword rules, instant, free, always available (the fallback)
 *   gemini  Google's model, on request, limited by a daily call budget
 */
import { z } from "zod";
import { DsatCategorySchema } from "./dsats.js";
import { DSAT_DRIVERS } from "./scores.js";

export const AI_SOURCES = ["rules", "gemini"] as const;
export type AiSource = (typeof AI_SOURCES)[number];

/** Words, not a number: models are bad at calibrated probabilities, and people read words better */
export const CONFIDENCES = ["high", "medium", "low"] as const;
export type Confidence = (typeof CONFIDENCES)[number];

// ---------------------------------------------------------------------------
// Category suggestions
// ---------------------------------------------------------------------------

export const SuggestionSchema = z.object({
  source: z.enum(AI_SOURCES),
  categoryId: z.number().int().nullable(), // null = no idea (e.g. no comment)
  categoryPath: z.array(DsatCategorySchema),
  driver: z.enum(DSAT_DRIVERS).nullable(),
  confidence: z.enum(CONFIDENCES),
  reason: z.string(), // short explanation shown to the manager
  model: z.string().nullable(), // e.g. "gemini-3.6-flash"; null for rules
  createdAt: z.iso.datetime(),
});
export type Suggestion = z.infer<typeof SuggestionSchema>;

/** GET /api/ai/suggestions/:dsatId */
export const DsatSuggestionsSchema = z.object({
  rules: SuggestionSchema.nullable(),
  ai: SuggestionSchema.nullable(),
  aiEnabled: z.boolean(),
  callsLeftToday: z.number().int().nullable(), // null when AI is off
});
export type DsatSuggestions = z.infer<typeof DsatSuggestionsSchema>;

/** POST /api/ai/suggestions: ask Gemini for some DSATs (given ids, or "the next N in my queue") */
export const AskSuggestionsSchema = z
  .object({
    dsatIds: z.array(z.number().int().positive()).min(1).max(20).optional(),
    next: z.number().int().min(1).max(20).optional(),
  })
  .refine((b) => !!b.dsatIds !== !!b.next, { message: "Send either dsatIds or next" });
export type AskSuggestions = z.infer<typeof AskSuggestionsSchema>;

export const AskSuggestionsResultSchema = z.object({
  suggested: z.number().int(), // got a Gemini suggestion
  skipped: z.number().int(), // already had one, no comment, or not yours
  fallbackReason: z.string().nullable(), // why Gemini wasn't used (budget, quota, off...)
});
export type AskSuggestionsResult = z.infer<typeof AskSuggestionsResultSchema>;

// ---------------------------------------------------------------------------
// Weekly themes
// ---------------------------------------------------------------------------

export const ThemeSchema = z.object({
  driver: z.enum(DSAT_DRIVERS),
  title: z.string(),
  detail: z.string(),
  // Counted by SQL, never by the model
  count: z.number().int(),
  previousCount: z.number().int(),
});
export type Theme = z.infer<typeof ThemeSchema>;

export const WeeklyThemesSchema = z.object({
  scopeLabel: z.string(),
  weekStart: z.string(), // YYYY-MM-DD, a Monday
  weekEnd: z.string(), // the Sunday
  source: z.enum(AI_SOURCES),
  model: z.string().nullable(),
  generatedAt: z.iso.datetime(),
  dsats: z.number().int(),
  previousDsats: z.number().int(),
  analysed: z.number().int(), // drivers picked by managers; the rest estimated by the rules
  headline: z.string(),
  themes: z.array(ThemeSchema),
  watch: z.array(z.string()),
});
export type WeeklyThemes = z.infer<typeof WeeklyThemesSchema>;

/** GET /api/ai/themes?week=&siteCode= : null when not generated yet */
export const ThemesResponseSchema = z.object({
  themes: WeeklyThemesSchema.nullable(),
  weekStart: z.string(),
  aiEnabled: z.boolean(),
  // After generating: why Gemini wasn't used (the template wrote it instead)
  fallbackReason: z.string().nullable().optional(),
});
export type ThemesResponse = z.infer<typeof ThemesResponseSchema>;

// ---------------------------------------------------------------------------
// How good are the suggestions, and how much AI did we use?
// ---------------------------------------------------------------------------

export const SourceStatsSchema = z.object({
  source: z.enum(AI_SOURCES),
  made: z.number().int(), // suggestions made for DSATs in your scope (rules: when first opened; AI: when someone asked)
  decided: z.number().int(), // ...whose DSAT a manager has since submitted
  driverMatches: z.number().int(), // the manager kept the suggested driver
  exactMatches: z.number().int(), // ...and the suggested category (or one under it)
});
export type SourceStats = z.infer<typeof SourceStatsSchema>;

/** One per request in ai_calls. Must list every kind ai/service.ts logs (llm.ts LlmErrorKind + ok + invalid) */
export const AI_CALL_STATUSES = ["ok", "invalid", "quota", "busy", "timeout", "error"] as const;

export const AiStatsSchema = z.object({
  sources: z.array(SourceStatsSchema),
  usage: z.object({
    enabled: z.boolean(),
    model: z.string().nullable(),
    callsToday: z.number().int(),
    dailyLimit: z.number().int(),
    batchSize: z.number().int(), // DSATs per AI request (the queue button asks about this many)
    // Admins only: the latest calls, for troubleshooting
    recent: z.array(
      z.object({
        purpose: z.string(),
        status: z.enum(AI_CALL_STATUSES),
        items: z.number().int(),
        latencyMs: z.number().int(),
        error: z.string().nullable(),
        createdAt: z.iso.datetime(),
      }),
    ),
  }),
});
export type AiStats = z.infer<typeof AiStatsSchema>;
