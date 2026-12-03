/**
 * Entry point: load config, open the database, build the app, start
 * listening, and start the ingestion schedule and the email sender.
 * Run with `npm run dev` (auto-restarts on save) or `npm start` after a build.
 */
import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { DemoUsers } from "./auth/demo-users.js";
import { deleteExpiredSessions } from "./auth/sessions.js";
import { openDatabase } from "./db/client.js";
import { GeminiClient } from "./ai/llm.js";
import { AiService } from "./ai/service.js";
import { ensureDefaultCategories } from "./dsats/categories.js";
import { EmailSender } from "./emails/sender.js";
import { LogTransport, SmtpTransport } from "./emails/transport.js";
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

// The DSAT category tree (7 drivers > reasons > sub-reasons), the first time only
const seeded = await ensureDefaultCategories(database.db);
if (seeded) console.log(`DSAT categories: created the default tree (${seeded} categories)`);

// Demo logins for every role (on by default outside production)
const demoUsers = config.DEMO_USERS ? new DemoUsers(database.db, config.DEMO_PASSWORD) : null;
if (demoUsers) {
  const added = await demoUsers.ensure(); // the admin now; site + manager logins once the roster arrives
  if (added) console.log(`Demo logins: added ${added} (password: ${config.DEMO_PASSWORD})`);
}

const ingestion = new IngestionService(
  database.db,
  () => new VendorClient({ baseUrl: config.VENDOR_BASE_URL, apiKey: config.VENDOR_API_KEY }),
  {
    // New managers in the roster get a demo login straight away
    onRosterSynced: demoUsers
      ? async () => {
          const added = await demoUsers.ensure();
          if (added) console.log(`Demo logins: added ${added} for new roster entries`);
        }
      : undefined,
    overlapMinutes: config.INGEST_OVERLAP_MINUTES,
    initialLookbackDays: config.INGEST_INITIAL_LOOKBACK_DAYS,
    scheduleMinutes: config.INGEST_ENABLED ? config.INGEST_EVERY_MINUTES : null,
  },
);
const interrupted = await ingestion.markInterruptedRuns();
if (interrupted) console.log(`Marked ${interrupted} interrupted ingestion run(s) as failed`);

// Coaching emails (M6): SMTP if configured, otherwise a one-line console log per email
const emailSender = new EmailSender(database.db, config.SMTP_URL ? new SmtpTransport(config.SMTP_URL) : new LogTransport(), {
  from: config.EMAIL_FROM,
});
const stopEmails = emailSender.start(config.EMAIL_SEND_EVERY_SECONDS);
console.log(`Emails: ${config.SMTP_URL ? "SMTP" : "console log (no SMTP_URL)"}, checking the outbox every ${config.EMAIL_SEND_EVERY_SECONDS}s`);

// AI (M7): Gemini when a key is set; otherwise everything uses the built-in rules
const ai = new AiService(
  database.db,
  config.GOOGLE_API_KEY
    ? new GeminiClient({
        apiKey: config.GOOGLE_API_KEY,
        model: config.GEMINI_MODEL,
        timeoutMs: config.AI_TIMEOUT_SECONDS * 1000,
        thinking: config.AI_THINKING_LEVEL,
      })
    : null,
  { dailyLimit: config.AI_DAILY_CALL_LIMIT, batchSize: config.AI_BATCH_SIZE },
);
console.log(
  config.GOOGLE_API_KEY
    ? `AI: ${config.GEMINI_MODEL}${config.AI_THINKING_LEVEL ? ` (thinking: ${config.AI_THINKING_LEVEL})` : ""}, up to ${config.AI_DAILY_CALL_LIMIT} calls a day`
    : "AI: off (no GOOGLE_API_KEY), suggestions and themes use the built-in rules",
);

const app = createApp(config, { database, ingestion, emailSender, ai, demoUsers });

// Tidy up expired logins once an hour
const sessionCleanup = setInterval(() => deleteExpiredSessions(database.db).catch(console.error), 60 * 60_000);
sessionCleanup.unref();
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
    stopEmails();
    server.close(async () => {
      await database.close();
      process.exit(0);
    });
  });
}
