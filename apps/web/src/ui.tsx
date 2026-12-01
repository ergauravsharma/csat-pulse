/**
 * Small pieces shared by the DSAT pages.
 */
import { useEffect, useState } from "react";
import type { DsatCategory, DsatListItem } from "@csat-pulse/shared";
import { fetchCategories } from "./api";

/** Whole days since a date: how long a DSAT has been waiting */
export function ageDays(iso: string, now = Date.now()): number {
  return Math.floor((now - new Date(iso).getTime()) / (24 * 60 * 60 * 1000));
}

/** Status in plain words, coloured: "Returned by QA" stands out because it needs action */
export function StatusPill({ status, qaStatus }: Pick<DsatListItem, "status" | "qaStatus">) {
  let text: string;
  let tone: string;
  if (status === "withdrawn") [text, tone] = ["Withdrawn", "grey"];
  else if (status === "actioned" && qaStatus === "approved") [text, tone] = ["Approved", "green"];
  else if (status === "actioned") [text, tone] = ["Waiting for QA", "blue"];
  else if (qaStatus === "returned") [text, tone] = ["Returned by QA", "red"];
  else if (status === "in_review") [text, tone] = ["In progress", "amber"];
  else [text, tone] = ["Open", "amber"];
  return <span className={`pill pill-${tone}`}>{text}</span>;
}

/**
 * The category tree, fetched once and shared by every component that asks
 * (a simple in-memory cache: the tree rarely changes).
 */
let cached: Promise<DsatCategory[]> | null = null;
export function useCategories(): DsatCategory[] | null {
  const [categories, setCategories] = useState<DsatCategory[] | null>(null);
  useEffect(() => {
    cached ??= fetchCategories().catch((e) => {
      cached = null; // let the next page try again
      throw e;
    });
    cached.then(setCategories).catch(() => setCategories([]));
  }, []);
  return categories;
}
/** Forget the cached tree (after an admin edits it) */
export function refreshCategories() {
  cached = null;
}
