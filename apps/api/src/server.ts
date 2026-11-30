/**
 * Entry point: load config, open the database, build the app, start
 * listening, and start the ingestion schedule.
 * Run with `npm run dev` (auto-restarts on save) or `npm start` after a build.
 */
import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { openDatabase } from "./db/client.js";
import { startScheduler } from "./ingestion/scheduler.js";
import { IngestionService } from "./ingestion/service.js";
import { VendorClient } from "./ingestion/vendor-client.js";

const config = loadConfig(); // fails fast here if the environment is wrong

// Open the database and apply any new migrations
const database = await openDatabase({
  databaseUrl: config.DATABASE_URL,
  pgliteDir: config.PGLITE_DIR,
  migrationsDir: config.MIGRATIONS_DIR,
});
console.log(`Database: ${database.kind === "pglite" ? `PGlite at ${config.PGLITE_DIR}` : "Postgres (DATABASE_URL)"}`);

const ingestion = new IngestionService(
  database.db,
  () => new VendorClient({ baseUrl: config.VENDOR_BASE_URL, apiKey: config.VENDOR_API_KEY }),
  {
    overlapMinutes: config.INGEST_OVERLAP_MINUTES,
    initialLookbackDays: config.INGEST_INITIAL_LOOKBACK_DAYS,
    scheduleMinutes: config.INGEST_ENABLED ? config.INGEST_EVERY_MINUTES : null,
  },
);
const interrupted = await ingestion.markInterruptedRuns();
if (interrupted) console.log(`Marked ${interrupted} interrupted ingestion run(s) as failed`);

const app = createApp(config, { database, ingestion });
const server = app.listen(config.API_PORT, () => {
  console.log(`CSAT Pulse API listening on http://localhost:${config.API_PORT} (${config.NODE_ENV})`);
});

const stopScheduler = config.INGEST_ENABLED
  ? startScheduler(ingestion, config.INGEST_EVERY_MINUTES)
  : () => {};
console.log(
  config.INGEST_ENABLED
    ? `Ingestion: polling ${config.VENDOR_BASE_URL} every ${config.INGEST_EVERY_MINUTES} min`
    : "Ingestion: automatic polling is OFF (INGEST_ENABLED=false)",
);

// Stop cleanly on Ctrl+C or when the host restarts us: stop polling,
// finish open requests, then close the database (PGlite flushes to disk)
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`${signal} received, shutting down...`);
    stopScheduler();
    server.close(async () => {
      await database.close();
      process.exit(0);
    });
  });
}
