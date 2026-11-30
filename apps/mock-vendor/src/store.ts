/**
 * In-memory list of survey responses, always kept sorted by
 * (responded_at, survey_id), with cursor-based paging.
 *
 * Why cursors instead of ?page=3: if new surveys arrive while a client is
 * paging, "page 3" shifts and rows get skipped or repeated. A cursor says
 * "continue right after THIS survey", which stays correct as data grows.
 * Most real APIs (Stripe, Slack, GitHub) page this way.
 *
 * Finding positions uses BINARY SEARCH: halve the list each step instead
 * of checking every row, so finding a spot in 100,000 surveys takes ~17
 * comparisons instead of up to 100,000.
 */
import type { VendorSurvey } from "@csat-pulse/shared";

/** The sort key of a survey: time first, then ID to break ties. */
interface Position {
  t: string; // responded_at (ISO strings in UTC sort correctly as text)
  id: string; // survey_id
}

function compare(a: Position, b: Position): number {
  if (a.t !== b.t) return a.t < b.t ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

const positionOf = (s: VendorSurvey): Position => ({ t: s.responded_at, id: s.survey_id });

/** Cursor = the position of the last row the client received, as a URL-safe string. */
export function encodeCursor(position: Position): string {
  return Buffer.from(JSON.stringify(position)).toString("base64url");
}

/** Returns null if the cursor isn't one we made (garbled, edited, from elsewhere). */
export function decodeCursor(cursor: string): Position | null {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof value?.t === "string" && typeof value?.id === "string") return { t: value.t, id: value.id };
    return null;
  } catch {
    return null;
  }
}

export interface PageRequest {
  /** Only surveys with responded_at >= since (ISO). Optional. */
  since?: string;
  /** Only surveys AFTER this position (from a previous page). Optional. */
  after?: Position;
  /** Max rows to return */
  limit: number;
}

export interface Page {
  data: VendorSurvey[];
  /** Position of the last row, if there may be more rows after it */
  next: Position | null;
}

export class ResponseStore {
  private rows: VendorSurvey[] = [];

  constructor(initial: VendorSurvey[] = []) {
    for (const survey of initial) this.add(survey);
  }

  get size(): number {
    return this.rows.length;
  }

  /**
   * Index of the first row whose position is > `position`
   * (or >= it, when inclusive). Classic binary search.
   */
  private firstIndexAfter(position: Position, inclusive: boolean): number {
    let low = 0;
    let high = this.rows.length; // answer is somewhere in [low, high]
    while (low < high) {
      const mid = (low + high) >>> 1; // middle index (>>> 1 = divide by 2, rounded down)
      const c = compare(positionOf(this.rows[mid]!), position);
      const goesBefore = inclusive ? c < 0 : c <= 0;
      if (goesBefore) low = mid + 1; // answer is to the right of mid
      else high = mid; // mid could be the answer; keep looking left
    }
    return low;
  }

  /**
   * Add a survey in its sorted place. Usually that's the end (new surveys
   * are newest), but a late arrival can land earlier, just like with real
   * vendors. That's why M2's ingestion re-reads a small overlap window.
   */
  add(survey: VendorSurvey): void {
    const index = this.firstIndexAfter(positionOf(survey), false);
    this.rows.splice(index, 0, survey);
  }

  page({ since, after, limit }: PageRequest): Page {
    // Start at whichever is later: the `since` time or the cursor position.
    // The empty-string id makes `since` sort before any survey at that exact time.
    let start = since ? this.firstIndexAfter({ t: since, id: "" }, true) : 0;
    if (after) start = Math.max(start, this.firstIndexAfter(after, false));

    const data = this.rows.slice(start, start + limit);
    const hasMore = start + limit < this.rows.length;
    const last = data[data.length - 1];
    return { data, next: hasMore && last ? positionOf(last) : null };
  }
}
