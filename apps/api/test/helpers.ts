/**
 * Test setup shared by the API tests: a REAL mock vendor on a random local
 * port, a fresh database, and the API wired to both.
 * Each call gives a fresh, isolated world: nothing leaks between tests.
 *
 * Database: in-memory PGlite by default (nothing to install). If
 * TEST_DATABASE_URL points at a Postgres server (CI does this), each world
 * gets its OWN new database on that server instead, dropped afterwards.
 * Same tests, both drivers, so production's driver is proven too.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { generateDataset } from "@csat-pulse/fake-data";
import { createVendorApp, ResponseStore } from "@csat-pulse/mock-vendor";
import type { VendorSurvey } from "@csat-pulse/shared";
import pg from "pg";
import request from "supertest";
import { expect } from "vitest";
import { DemoUsers } from "../src/auth/demo-users.js";
import { LoginRateLimiter } from "../src/auth/rate-limit.js";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db/client.js";
import { ensureDefaultCategories } from "../src/dsats/categories.js";
import { AiService } from "../src/ai/service.js";
import { EmailSender } from "../src/emails/sender.js";
import { MemoryTransport } from "../src/emails/transport.js";
import { IngestionService } from "../src/ingestion/service.js";
import { VendorClient } from "../src/ingestion/vendor-client.js";
import { FakeLlm } from "./fake-llm.js";

export const END = new Date("2026-12-01T00:00:00Z");
export const VENDOR_KEY = "test-vendor-key";
export const DEMO_PASSWORD = "demo-pass-123";
export const ADMIN_EMAIL = "admin@demo.example";

export interface TestWorldOptions {
  surveys?: number;
  /** Share of vendor calls that fail with 503 */
  failureRate?: number;
  /** Random source for the vendor's failures (to make them predictable) */
  random?: () => number;
  /** The key the API sends (set wrong to test auth failures) */
  apiSendsKey?: string;
  /** AI calls allowed per day (M7) */
  aiDailyLimit?: number;
}

export async function createTestWorld(options: TestWorldOptions = {}) {
  // 1. The fake vendor, listening on port 0 = "any free port"
  const dataset = generateDataset({ seed: 42, surveys: options.surveys ?? 1000, months: 6, end: END });
  const vendorStore = new ResponseStore(dataset.history.map((g) => g.survey));
  const vendorApp = createVendorApp({
    store: vendorStore,
    roster: dataset.roster,
    factory: dataset.factory,
    apiKey: VENDOR_KEY,
    failureRate: options.failureRate ?? 0,
    random: options.random,
  });
  const vendorServer: Server = await new Promise((resolve) => {
    const s = vendorApp.listen(0, () => resolve(s));
  });
  const vendorUrl = `http://127.0.0.1:${(vendorServer.address() as AddressInfo).port}`;

  // 2. A throwaway in-memory database with all migrations applied
  const config = loadConfig({
    NODE_ENV: "test",
    PGLITE_DIR: "memory://",
    VENDOR_BASE_URL: vendorUrl,
    VENDOR_API_KEY: VENDOR_KEY,
    DEMO_PASSWORD,
  });
  const server = await freshServerDatabase();
  const database = await openDatabase({
    databaseUrl: server?.url,
    pgliteDir: "memory://",
    migrationsDir: config.MIGRATIONS_DIR,
  });

  // 3. The ingestion service. Retries wait 0 ms so tests stay fast
  let apiKey = options.apiSendsKey ?? VENDOR_KEY;
  await ensureDefaultCategories(database.db);

  // 4. Demo logins (admin now; site + manager logins after the first roster sync)
  const demoUsers = new DemoUsers(database.db, DEMO_PASSWORD);
  await demoUsers.ensure();
  const limiter = new LoginRateLimiter();

  const ingestion = new IngestionService(
    database.db,
    () => new VendorClient({ baseUrl: vendorUrl, apiKey, sleep: async () => {} }),
    {
      onRosterSynced: () => demoUsers.ensure(),
      overlapMinutes: 60,
      initialLookbackDays: 200,
      scheduleMinutes: null,
      pageSize: 250,
      now: () => new Date(END.getTime() + 60 * 60_000),
    },
  );

  // 5. Emails go to an in-memory "mail server" the tests can read (and make fail),
  //    on a clock the tests can move forward to reach retry times
  const mail = new MemoryTransport();
  const clock = { offsetMs: 0 }; // real time + this; tests move it forward
  const emailSender = new EmailSender(database.db, mail, { from: config.EMAIL_FROM, now: () => new Date(Date.now() + clock.offsetMs) });

  // 6. AI with a fake model the tests control (and a small daily budget, to test running out)
  const llm = new FakeLlm();
  const ai = new AiService(database.db, llm, { dailyLimit: options.aiDailyLimit ?? 15, batchSize: 10, sleep: async () => {} });

  const app = createApp(config, { database, ingestion, emailSender, ai, demoUsers, limiter });

  return {
    app,
    config,
    database,
    db: database.db,
    ingestion,
    emailSender,
    mail,
    ai,
    llm,
    /** The email sender's clock: move it forward to reach a retry time */
    clock,
    dataset,
    vendorStore,
    demoUsers,
    limiter,
    /** Change the key the API uses (e.g. fix a wrong key) */
    setApiKey: (key: string) => {
      apiKey = key;
    },
    /** Add a survey to the vendor, as if a customer just submitted it */
    addVendorSurvey: (survey: VendorSurvey) => vendorStore.add(survey),
    close: async () => {
      await new Promise((r) => vendorServer.close(r));
      await database.close();
      await server?.drop();
    },
  };
}

/**
 * Sign in through the real login endpoint. Returns a supertest "agent",
 * which keeps the session cookie like a browser, for the following requests.
 */
export async function signIn(app: Parameters<typeof request.agent>[0], email: string, password = DEMO_PASSWORD) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/login").send({ email, password });
  expect(res.status, `login as ${email}: ${JSON.stringify(res.body)}`).toBe(200);
  return agent;
}

/** Distinct cases in the vendor data (= expected survey_responses rows) */
export function distinctCases(surveys: VendorSurvey[]): number {
  return new Set(surveys.map((s) => s.case_id)).size;
}

/**
 * With TEST_DATABASE_URL set: create a uniquely named database for one test
 * world and return its URL plus a function to drop it. Without: null (use PGlite).
 */
async function freshServerDatabase(): Promise<{ url: string; drop: () => Promise<void> } | null> {
  const base = process.env.TEST_DATABASE_URL;
  if (!base) return null;

  const name = `csat_test_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();

  const url = new URL(base);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: async () => {
      const c = new pg.Client({ connectionString: base });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await c.end();
    },
  };
}
