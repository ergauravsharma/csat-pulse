/**
 * The ingestion job: poll, backfill and CSV import, each logged as a run.
 *
 * POLL (every few minutes):
 *   1. Refresh the roster (new agents, team moves)
 *   2. Read surveys from (last newest survey - overlap) onwards, following
 *      cursors to the end. The overlap catches late arrivals; the upsert
 *      makes re-reading harmless.
 *   3. Save each page in its own transaction
 *   4. Record the new "high watermark" ONLY if the run succeeded, so a
 *      failed run is simply repeated next time and nothing is lost
 *
 * Only one run at a time (in this process). A run left "running" by a crash
 * is marked failed when the API starts again.
 */
import type { IngestionRun, IngestionStatus } from "@csat-pulse/shared";
import { and, count, desc, eq, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { dsats, ingestionRuns, surveyResponses } from "../db/schema.js";
import { parseSurveyCsv, type CsvRowError } from "./csv.js";
import { toResponseRow } from "./mapping.js";
import type { VendorClient } from "./vendor-client.js";
import { lookupFromDb, lookupFromRoster, saveResponses, saveRoster, type SaveResult } from "./writer.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CSV_BATCH = 500;

export class AlreadyRunningError extends Error {
  constructor() {
    super("An ingestion run is already in progress. Try again when it finishes.");
  }
}

export interface IngestionOptions {
  /** Called after every roster sync, e.g. to create demo logins for new managers (M3) */
  onRosterSynced?: () => Promise<unknown>;
  overlapMinutes: number;
  initialLookbackDays: number;
  /** Rows per vendor page (max 500) */
  pageSize?: number;
  /** For the status endpoint; null = automatic polling off */
  scheduleMinutes: number | null;
  now?: () => Date;
}

/** Counters filled in while a run works */
type Counters = Omit<IngestionRun, "id" | "kind" | "status" | "startedAt" | "finishedAt" | "error" | "since" | "until" | "highWatermark"> & {
  since: Date | null;
  until: Date | null;
  highWatermark: Date | null;
};

type RunRow = typeof ingestionRuns.$inferSelect;

export class IngestionService {
  private busy = false;
  private readonly now: () => Date;

  constructor(
    private readonly db: Db,
    /** A fresh vendor client per run, so each run reports its own retry count */
    private readonly makeClient: () => VendorClient,
    private readonly options: IngestionOptions,
  ) {
    this.now = options.now ?? (() => new Date());
  }

  get isRunning(): boolean {
    return this.busy;
  }

  // -------------------------------------------------------------------------
  // Runs
  // -------------------------------------------------------------------------

  /** The regular job: everything new since the last successful poll. */
  async runPoll(): Promise<IngestionRun> {
    const last = await this.lastSuccessfulPoll();
    const since = last?.highWatermark
      ? new Date(last.highWatermark.getTime() - this.options.overlapMinutes * MINUTE)
      : new Date(this.now().getTime() - this.options.initialLookbackDays * DAY);

    return this.exclusive("poll", async (c) => {
      c.since = since;
      c.highWatermark = last?.highWatermark ?? null; // stays put if nothing newer arrives
      await this.readFromVendor(c, since, null);
    });
  }

  /** Re-read a past window, e.g. after the vendor fixed old data. Doesn't move the watermark. */
  async runBackfill(from: Date, to: Date): Promise<IngestionRun> {
    return this.exclusive("backfill", async (c) => {
      c.since = from;
      c.until = to;
      await this.readFromVendor(c, from, to);
    });
  }

  /** Import an uploaded CSV. Returns the run plus the first few row errors. */
  async importCsv(text: string): Promise<{ run: IngestionRun; errors: CsvRowError[] }> {
    // Parse BEFORE starting a run: a broken file (bad CSV, missing columns)
    // throws CsvFormatError -> the route answers 400, and no run is logged
    const parsed = parseSurveyCsv(text);
    const errors = parsed.errors;

    const run = await this.exclusive("csv", async (c) => {
      c.fetched = parsed.rows;
      c.rejected = parsed.errors.length;

      const agents = await lookupFromDb(this.db);
      // Save in batches so a 50,000-row file doesn't become one giant statement
      for (let i = 0; i < parsed.surveys.length; i += CSV_BATCH) {
        const rows = parsed.surveys.slice(i, i + CSV_BATCH).map((s) => toResponseRow(s, agents, "csv"));
        add(c, await saveResponses(this.db, rows));
        c.pages += 1;
      }
    });
    return { run, errors: errors.slice(0, 20) };
  }

  /** Shared by poll and backfill: roster, then pages of responses until done. */
  private async readFromVendor(c: Counters, since: Date, until: Date | null): Promise<void> {
    const client = this.makeClient();
    try {
      const roster = await client.getRoster();
      await saveRoster(this.db, roster);
      await this.options.onRosterSynced?.();
      const agents = lookupFromRoster(roster);

      let cursor: string | null = null;
      let reachedEnd = false;
      do {
        const page = await client.getResponses({ since, cursor, limit: this.options.pageSize ?? 500 });
        c.pages += 1;
        c.fetched += page.surveys.length + page.rejected.length;
        c.rejected += page.rejected.length;

        // Backfill: keep only rows before `until`; the list is sorted, so once
        // we see one at/after `until` there's nothing more to read
        let surveys = page.surveys;
        if (until) {
          surveys = surveys.filter((s) => new Date(s.responded_at) < until);
          reachedEnd = surveys.length < page.surveys.length;
        }

        add(c, await saveResponses(this.db, surveys.map((s) => toResponseRow(s, agents, "api"))));

        for (const s of surveys) {
          const t = new Date(s.responded_at);
          if (!c.highWatermark || t > c.highWatermark) c.highWatermark = t;
        }
        cursor = page.nextCursor;
      } while (cursor && !reachedEnd);
    } finally {
      c.retries = client.retries; // report retries even if the run failed
    }
  }

  /**
   * Run `work` as a logged ingestion run, one at a time:
   * insert a "running" row, do the work, then save the counters as
   * "succeeded" or "failed" (with the error message).
   */
  private async exclusive(kind: IngestionRun["kind"], work: (c: Counters) => Promise<void>): Promise<IngestionRun> {
    if (this.busy) throw new AlreadyRunningError();
    this.busy = true;
    try {
      const [row] = await this.db.insert(ingestionRuns).values({ kind, status: "running", startedAt: this.now() }).returning();
      const c: Counters = {
        since: null, until: null, highWatermark: null,
        pages: 0, fetched: 0, inserted: 0, updated: 0, unchanged: 0, rejected: 0, newDsats: 0, withdrawnDsats: 0, retries: 0,
      };

      let status: "succeeded" | "failed" = "succeeded";
      let error: string | null = null;
      try {
        await work(c);
      } catch (e) {
        status = "failed";
        error = (e as Error).message;
      }

      const [done] = await this.db
        .update(ingestionRuns)
        .set({ ...c, status, error, finishedAt: this.now() })
        .where(eq(ingestionRuns.id, row!.id))
        .returning();
      return toApiRun(done!);
    } finally {
      this.busy = false;
    }
  }

  // -------------------------------------------------------------------------
  // Reading state
  // -------------------------------------------------------------------------

  private async lastSuccessfulPoll(): Promise<RunRow | undefined> {
    const [row] = await this.db
      .select()
      .from(ingestionRuns)
      .where(and(eq(ingestionRuns.kind, "poll"), eq(ingestionRuns.status, "succeeded")))
      .orderBy(desc(ingestionRuns.id))
      .limit(1);
    return row;
  }

  /** Call once at startup: runs still "running" were cut off by a crash or restart. */
  async markInterruptedRuns(): Promise<number> {
    const rows = await this.db
      .update(ingestionRuns)
      .set({ status: "failed", error: "Interrupted: the API stopped during this run", finishedAt: this.now() })
      .where(eq(ingestionRuns.status, "running"))
      .returning({ id: ingestionRuns.id });
    return rows.length;
  }

  async listRuns(limit = 20): Promise<IngestionRun[]> {
    const rows = await this.db.select().from(ingestionRuns).orderBy(desc(ingestionRuns.id)).limit(limit);
    return rows.map(toApiRun);
  }

  /**
   * Status for the web card. `inScope` limits the TOTALS to what the user may
   * see (M3), e.g. a Manila manager's counts are only their team's cases.
   * The run information itself is about the whole job.
   */
  async status(inScope?: SQL): Promise<IngestionStatus> {
    // Count DSATs through their survey row, so the scope condition applies
    const countDsats = async (extra?: SQL) => {
      const [row] = await this.db
        .select({ n: count() })
        .from(dsats)
        .innerJoin(surveyResponses, eq(dsats.caseId, surveyResponses.caseId))
        .where(and(inScope, extra));
      return row?.n ?? 0;
    };

    const [responses, dsatCount, openDsats, [lastRun], lastPoll] = await Promise.all([
      this.db.$count(surveyResponses, inScope),
      countDsats(),
      countDsats(eq(dsats.status, "open")),
      this.db.select().from(ingestionRuns).orderBy(desc(ingestionRuns.id)).limit(1),
      this.lastSuccessfulPoll(),
    ]);
    return {
      running: this.busy,
      scheduleMinutes: this.options.scheduleMinutes,
      lastSuccessAt: lastPoll?.finishedAt?.toISOString() ?? null,
      lastRun: lastRun ? toApiRun(lastRun) : null,
      totals: { responses, dsats: dsatCount, openDsats },
    };
  }
}

/** Add one batch's counts to the run's totals */
function add(c: Counters, r: SaveResult): void {
  c.inserted += r.inserted;
  c.updated += r.updated;
  c.unchanged += r.unchanged;
  c.newDsats += r.newDsats;
  c.withdrawnDsats += r.withdrawnDsats;
}

/** Database row -> the shape the API returns (dates as ISO strings) */
export function toApiRun(row: RunRow): IngestionRun {
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return {
    id: row.id,
    kind: row.kind as IngestionRun["kind"],
    status: row.status as IngestionRun["status"],
    startedAt: row.startedAt.toISOString(),
    finishedAt: iso(row.finishedAt),
    since: iso(row.since),
    until: iso(row.until),
    highWatermark: iso(row.highWatermark),
    pages: row.pages,
    fetched: row.fetched,
    inserted: row.inserted,
    updated: row.updated,
    unchanged: row.unchanged,
    rejected: row.rejected,
    newDsats: row.newDsats,
    withdrawnDsats: row.withdrawnDsats,
    retries: row.retries,
    error: row.error,
  };
}
