/**
 * /api/ai: category suggestions, weekly themes and AI usage (M7).
 *
 *   GET  /api/ai/suggestions/:dsatId     rules + Gemini suggestions for one DSAT
 *   POST /api/ai/suggestions             ask Gemini  {dsatIds: [..]} or {next: N}, up to AI_BATCH_SIZE   (people who work DSATs)
 *   GET  /api/ai/themes?week=&siteCode=  this scope's themes for a week (null if not made yet)
 *   POST /api/ai/themes  {week?, siteCode?}  make (or remake) them                   (everyone but viewers)
 *   GET  /api/ai/stats                   how often managers kept the suggestions + AI usage today
 *
 * Everything is scoped like the DSATs (M3). AI problems never cause errors here:
 * they come back as a `fallbackReason`, and the non-AI version is used instead.
 */
import { AskSuggestionsSchema, WORK_ROLES, type AiStats, type ThemesResponse } from "@csat-pulse/shared";
import { desc } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { aiCalls } from "../db/schema.js";
import { requireAuth, requireRole } from "../auth/middleware.js";
import type { AiService } from "../ai/service.js";
import { askGemini, getSuggestions, SuggestError, suggestionStats } from "../ai/suggest.js";
import { generateThemes, readThemes, resolveWeek, themesScope, ThemesError } from "../ai/themes.js";

const ThemesQuerySchema = z.object({
  week: z.string().max(10).optional(),
  siteCode: z.string().max(10).optional(),
});

export function aiRouter(db: Db, ai: AiService) {
  const router = Router();
  router.use(requireAuth);

  router.get("/suggestions/:dsatId", async (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.dsatId);
    if (!id.success) {
      res.status(404).json({ error: "DSAT not found" });
      return;
    }
    try {
      res.json(await getSuggestions(db, ai, id.data, req.scope!));
    } catch (err) {
      if (err instanceof SuggestError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.post("/suggestions", requireRole(...WORK_ROLES), async (req, res) => {
    const body = AskSuggestionsSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.issues.map((i) => i.message).join("; ") });
      return;
    }
    res.json(await askGemini(db, ai, req.user!, req.scope!, body.data));
  });

  router.get("/themes", async (req, res) => {
    const q = ThemesQuerySchema.safeParse(req.query);
    try {
      if (!q.success) throw new ThemesError("Invalid query");
      const monday = resolveWeek(q.data.week);
      const body: ThemesResponse = {
        themes: await readThemes(db, themesScope(req.scope!, q.data.siteCode), monday),
        weekStart: monday.toISOString().slice(0, 10),
        aiEnabled: ai.enabled,
      };
      res.json(body);
    } catch (err) {
      if (err instanceof ThemesError) {
        res.status(400).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.post("/themes", requireRole("admin", "site_admin", "manager", "qa"), async (req, res) => {
    const q = ThemesQuerySchema.safeParse(req.body ?? {});
    try {
      if (!q.success) throw new ThemesError("Invalid body");
      const monday = resolveWeek(q.data.week);
      const { themes, fallbackReason } = await generateThemes(db, ai, req.user!, themesScope(req.scope!, q.data.siteCode), monday);
      const body: ThemesResponse = { themes, weekStart: themes.weekStart, aiEnabled: ai.enabled, fallbackReason };
      res.json(body);
    } catch (err) {
      if (err instanceof ThemesError) {
        res.status(400).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.get("/stats", async (req, res) => {
    const isAdmin = req.user!.role === "admin";
    // The latest calls (errors included) are for admins only: they're about the whole system
    const recent = isAdmin ? await db.select().from(aiCalls).orderBy(desc(aiCalls.id)).limit(10) : [];
    const body: AiStats = {
      sources: await suggestionStats(db, req.scope!),
      usage: {
        enabled: ai.enabled,
        model: ai.model,
        callsToday: await ai.callsToday(),
        dailyLimit: ai.dailyLimit,
        batchSize: ai.batchSize,
        recent: recent.map((c) => ({
          purpose: c.purpose,
          status: c.status as AiStats["usage"]["recent"][number]["status"],
          items: c.items,
          latencyMs: c.latencyMs,
          error: c.error,
          createdAt: c.createdAt.toISOString(),
        })),
      },
    };
    res.json(body);
  });

  return router;
}
