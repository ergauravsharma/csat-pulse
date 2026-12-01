/**
 * The DSAT category tree: default contents, and helpers to walk it.
 *
 * Level 1 is always the 7 DSAT drivers (fixed codes, used in reports and the
 * M7 AI evaluation). Admins can rename them and add or switch off reasons
 * (level 2) and sub-reasons (level 3) in the app.
 */
import { DSAT_DRIVERS, type DsatCategory, type DsatDriver } from "@csat-pulse/shared";
import { asc, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { dsatCategories } from "../db/schema.js";

type Seed = { code: string; en: string; ja: string; children?: Seed[] };

/** The starting tree. Japanese labels for the Tokyo site (v2 kept EN + JA lists too). */
export const DEFAULT_CATEGORIES: Record<DsatDriver, Seed> = {
  product_issue: {
    code: "product_issue", en: "Product issue", ja: "製品の問題",
    children: [
      { code: "bug", en: "Bug or error", ja: "不具合・エラー", children: [
        { code: "crash", en: "App crashes", ja: "アプリが強制終了する" },
        { code: "sync_failure", en: "Sync failure or data loss", ja: "同期の失敗・データ消失" },
      ] },
      { code: "outage", en: "Service outage", ja: "サービス障害" },
      { code: "missing_feature", en: "Missing feature", ja: "機能不足" },
    ],
  },
  policy: {
    code: "policy", en: "Policy", ja: "ポリシー",
    children: [
      { code: "refund_denied", en: "Refund not allowed", ja: "返金不可" },
      { code: "cancellation_terms", en: "Cancellation terms or fees", ja: "解約条件・解約金" },
      { code: "plan_rules", en: "Plan change rules", ja: "プラン変更のルール" },
    ],
  },
  wait_time: {
    code: "wait_time", en: "Wait time", ja: "待ち時間",
    children: [
      { code: "long_queue", en: "Long queue or hold", ja: "長い待ち時間・保留" },
      { code: "slow_reply", en: "Slow email reply", ja: "メール返信の遅れ" },
      { code: "dropped_contact", en: "Call or chat dropped", ja: "通話・チャットの切断" },
    ],
  },
  agent_knowledge: {
    code: "agent_knowledge", en: "Agent knowledge", ja: "担当者の知識",
    children: [
      { code: "wrong_answer", en: "Wrong answer", ja: "誤った回答" },
      { code: "incomplete_troubleshooting", en: "Incomplete troubleshooting", ja: "不十分なトラブルシューティング" },
      { code: "no_follow_up", en: "Didn't follow up", ja: "フォローアップなし" },
    ],
  },
  agent_soft_skills: {
    code: "agent_soft_skills", en: "Agent soft skills", ja: "担当者の対応",
    children: [
      { code: "rude", en: "Rude or dismissive", ja: "失礼・冷淡な対応" },
      { code: "rushed", en: "Rushed the customer", ja: "急かした対応" },
      { code: "not_listening", en: "Didn't listen", ja: "話を聞かなかった" },
    ],
  },
  transfer: {
    code: "transfer", en: "Transfer", ja: "転送・たらい回し",
    children: [
      { code: "multiple_transfers", en: "Transferred several times", ja: "複数回の転送" },
      { code: "wrong_team", en: "Sent to the wrong team", ja: "誤った部署への転送" },
    ],
  },
  billing: {
    code: "billing", en: "Billing", ja: "請求",
    children: [
      { code: "double_charge", en: "Charged twice", ja: "二重請求" },
      { code: "wrong_amount", en: "Wrong amount", ja: "請求額の誤り" },
      { code: "charged_after_cancel", en: "Charged after cancelling", ja: "解約後の請求" },
    ],
  },
};

/** Drivers the agent could usually have prevented: pre-ticks "controllable" on the form */
export const CONTROLLABLE_DRIVERS: readonly DsatDriver[] = ["agent_knowledge", "agent_soft_skills"];

/** Fill the tree once, if it's empty. Safe to call on every start. */
export async function ensureDefaultCategories(db: Db): Promise<number> {
  if ((await db.$count(dsatCategories)) > 0) return 0;

  let added = 0;
  // Insert parent before children, so each child knows its parent's id.
  // All inside one transaction: either the whole tree is created, or none of it.
  type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
  async function insert(tx: Tx, seed: Seed, parentId: number | null, level: number, sortOrder: number) {
    const [row] = await tx
      .insert(dsatCategories)
      .values({ parentId, level, code: seed.code, labelEn: seed.en, labelJa: seed.ja, sortOrder })
      .returning({ id: dsatCategories.id });
    added += 1;
    for (const [i, child] of (seed.children ?? []).entries()) await insert(tx, child, row!.id, level + 1, i);
  }

  await db.transaction(async (tx) => {
    for (const [i, driver] of DSAT_DRIVERS.entries()) await insert(tx, DEFAULT_CATEGORIES[driver], null, 1, i);
  });
  return added;
}

export async function loadCategories(db: Db): Promise<DsatCategory[]> {
  return db
    .select()
    .from(dsatCategories)
    .orderBy(asc(dsatCategories.level), asc(dsatCategories.sortOrder), asc(dsatCategories.id));
}

/**
 * The chain from the top: [driver, reason, sub-reason] for a category id.
 * Walks up through parentId using a Map (one lookup per level).
 */
export function pathTo(categoryId: number, all: DsatCategory[]): DsatCategory[] {
  const byId = new Map(all.map((c) => [c.id, c]));
  const path: DsatCategory[] = [];
  let current = byId.get(categoryId);
  while (current) {
    path.unshift(current); // add to the front, so the driver ends up first
    current = current.parentId === null ? undefined : byId.get(current.parentId);
  }
  return path;
}

/** A category can be picked only if it and every parent above it are switched on. */
export function isSelectable(categoryId: number, all: DsatCategory[]): boolean {
  const path = pathTo(categoryId, all);
  return path.length > 0 && path.every((c) => c.active);
}

/** Make a code from an English label: "Charged twice!" -> "charged_twice" */
export function codeFromLabel(label: string): string {
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "category"
  );
}

export async function getCategory(db: Db, id: number): Promise<DsatCategory | undefined> {
  const [row] = await db.select().from(dsatCategories).where(eq(dsatCategories.id, id)).limit(1);
  return row;
}
