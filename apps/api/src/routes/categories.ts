/**
 * /api/dsat-categories: the category tree for the DSAT form, and editing it.
 *
 *   GET   /api/dsat-categories            switched-on categories (admins: ?all=true for every one)
 *   POST  /api/dsat-categories            add a reason / sub-reason  {parentId, labelEn, labelJa}   (admin)
 *   PATCH /api/dsat-categories/:id        rename, re-order, switch on/off                          (admin)
 *
 * Categories are never deleted: switched-off ones vanish from the form, but
 * DSATs already filed under them keep their labels (history stays true).
 */
import { CreateCategorySchema, UpdateCategorySchema } from "@csat-pulse/shared";
import { eq } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { dsatCategories } from "../db/schema.js";
import { requireAuth, requireRole } from "../auth/middleware.js";
import { codeFromLabel, getCategory, loadCategories } from "../dsats/categories.js";

const MAX_LEVEL = 3;

export function categoriesRouter(db: Db) {
  const router = Router();
  const admin = requireRole("admin");

  router.get("/", requireAuth, async (req, res) => {
    const all = await loadCategories(db);
    const wantsAll = req.query.all === "true" && req.user!.role === "admin";
    res.json({ categories: wantsAll ? all : all.filter((c) => c.active) });
  });

  router.post("/", admin, async (req, res) => {
    const body = CreateCategorySchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      return;
    }
    const parent = await getCategory(db, body.data.parentId);
    if (!parent) {
      res.status(400).json({ error: "Parent category not found" });
      return;
    }
    if (parent.level >= MAX_LEVEL) {
      res.status(400).json({ error: `Categories go ${MAX_LEVEL} levels deep at most` });
      return;
    }

    // A code unique among its siblings: "charged_twice", or "charged_twice_2" if taken
    const siblings = await db.select({ code: dsatCategories.code }).from(dsatCategories).where(eq(dsatCategories.parentId, parent.id));
    const taken = new Set(siblings.map((s) => s.code));
    const base = codeFromLabel(body.data.labelEn);
    let code = base;
    for (let n = 2; taken.has(code); n++) code = `${base}_${n}`;

    const [created] = await db
      .insert(dsatCategories)
      .values({ parentId: parent.id, level: parent.level + 1, code, labelEn: body.data.labelEn, labelJa: body.data.labelJa, sortOrder: siblings.length })
      .returning();
    res.status(201).json(created);
  });

  router.patch("/:id", admin, async (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    const body = UpdateCategorySchema.safeParse(req.body);
    if (!id.success || !body.success) {
      res.status(400).json({ error: "Invalid input" });
      return;
    }
    const existing = await getCategory(db, id.data);
    if (!existing) {
      res.status(404).json({ error: "Category not found" });
      return;
    }
    // The 7 drivers are fixed (reports and the AI eval rely on them): rename yes, switch off no
    if (existing.level === 1 && body.data.active === false) {
      res.status(400).json({ error: "The 7 top-level drivers can be renamed but not switched off" });
      return;
    }
    const [updated] = await db
      .update(dsatCategories)
      .set(body.data)
      .where(eq(dsatCategories.id, id.data))
      .returning();
    res.json(updated);
  });

  return router;
}
