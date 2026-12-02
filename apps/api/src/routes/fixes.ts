/**
 * /api/fixes: the fix library (M6). Every signed-in role can read it.
 *
 *   GET /api/fixes?q=&categoryId=&driver=&product=&limit=&cursor=
 *
 * See fixes/library.ts for what's shared and how search works.
 */
import { FixSearchSchema } from "@csat-pulse/shared";
import { Router } from "express";
import type { Db } from "../db/client.js";
import { requireAuth } from "../auth/middleware.js";
import { FixSearchError, searchFixes } from "../fixes/library.js";

export function fixesRouter(db: Db) {
  const router = Router();
  router.use(requireAuth);

  router.get("/", async (req, res) => {
    const params = FixSearchSchema.safeParse(req.query);
    if (!params.success) {
      res.status(400).json({ error: params.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      return;
    }
    try {
      res.json(await searchFixes(db, req.scope!, params.data));
    } catch (err) {
      if (err instanceof FixSearchError) {
        res.status(400).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  return router;
}
