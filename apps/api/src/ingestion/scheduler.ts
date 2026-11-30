/**
 * Runs a poll every N minutes while the API is up.
 * (v1 polled the vendor every 20 minutes; v2 pulled from Databricks every 3 hours.)
 *
 * A plain setInterval is enough for one API process. With several API
 * servers you'd move this to a single worker or a job queue, so they don't
 * all poll at once.
 */
import { AlreadyRunningError, type IngestionService } from "./service.js";

export function startScheduler(service: IngestionService, everyMinutes: number, log = console): () => void {
  async function tick() {
    try {
      const run = await service.runPoll();
      if (run.status === "succeeded") {
        log.log(`[ingest] poll #${run.id}: +${run.inserted} new, ${run.updated} updated, ${run.newDsats} new DSATs (${run.retries} retries)`);
      } else {
        log.error(`[ingest] poll #${run.id} failed: ${run.error}`);
      }
    } catch (error) {
      // A manual run (backfill / CSV) is in progress: just skip this tick
      if (error instanceof AlreadyRunningError) return;
      log.error("[ingest] poll crashed:", error);
    }
  }

  const first = setTimeout(tick, 3000); // shortly after startup
  const timer = setInterval(tick, everyMinutes * 60_000);

  // Return a "stop" function for clean shutdown
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
