/**
 * All settings come from environment variables, checked ONCE at startup.
 *
 * v1/v2 lesson: secrets lived in a committed .env and config.json, and a
 * missing variable only showed up as a crash deep inside a request. Here:
 *   - .env is git-ignored; .env.example documents every variable
 *   - zod validates the values, so a typo fails at startup with a clear message
 */
import { resolve } from "node:path";
import { z } from "zod";

export const DEV_VENDOR_KEY = "dev-vendor-key";

/** Treat "" the same as "not set" (a blank line in .env like DATABASE_URL=) */
const optionalString = z.preprocess((v) => (v === "" ? undefined : v), z.string().optional());

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    // z.coerce turns the string "4000" from the environment into the number 4000
    API_PORT: z.coerce.number().int().positive().default(4000),
    // Comma-separated list of front-end origins allowed to call the API
    CORS_ORIGINS: z.string().default("http://localhost:5173"),

    // --- Database (M2) ---
    // Empty = built-in PGlite saved in PGLITE_DIR. Set it to use a Postgres server.
    DATABASE_URL: optionalString,
    PGLITE_DIR: z.string().default("../../data/pglite"), // relative to apps/api
    MIGRATIONS_DIR: z.string().default("./drizzle"),

    // --- Survey vendor + ingestion (M2) ---
    VENDOR_BASE_URL: z.url().default("http://localhost:4010"),
    VENDOR_API_KEY: z.string().min(8).default(DEV_VENDOR_KEY),
    INGEST_ENABLED: z.stringbool().default(true), // "false" turns automatic polling off
    INGEST_EVERY_MINUTES: z.coerce.number().positive().default(5),
    // Re-read this many minutes before the last newest survey, to catch late arrivals
    INGEST_OVERLAP_MINUTES: z.coerce.number().nonnegative().default(60),
    // The very first poll reads this far back
    INGEST_INITIAL_LOOKBACK_DAYS: z.coerce.number().positive().default(200),

    // --- Reports (M5) ---
    // Month the fiscal year starts: 1 = January ... 12 = December. Default April (FY27 = Apr 2026 - Mar 2027)
    FISCAL_YEAR_START_MONTH: z.coerce.number().int().min(1).max(12).default(4),

    // --- Coaching emails (M6) ---
    // Empty = no mail server: emails are "sent" to the console and shown on the Emails page.
    // Local Mailpit (npm run db:up starts it): smtp://localhost:1025, inbox at http://localhost:8025
    SMTP_URL: optionalString,
    EMAIL_FROM: z.string().min(3).default("CSAT Pulse <no-reply@csat-pulse.example>"),
    // How often the sender checks the outbox
    EMAIL_SEND_EVERY_SECONDS: z.coerce.number().positive().default(10),

    // --- AI (M7) ---
    // Empty = AI off: every suggestion and summary uses the built-in rules instead
    GOOGLE_API_KEY: optionalString,
    GEMINI_MODEL: z.string().min(3).default("gemini-3.6-flash"),
    // The free tier allows about 20 requests a day; keep a few for other projects
    AI_DAILY_CALL_LIMIT: z.coerce.number().int().min(0).default(15),
    // Give up on a request after this long (the SDK's own default is to wait forever)
    AI_TIMEOUT_SECONDS: z.coerce.number().positive().default(60),
    // DSATs per AI request. Bigger = fewer requests (quota) but slower; must finish inside AI_TIMEOUT_SECONDS.
    // Measured 2-3 s per comment on gemini-3.6-flash, so 10 (~30 s) leaves room; 20 timed out.
    AI_BATCH_SIZE: z.coerce.number().int().min(1).max(20).default(10),
    // How much the model thinks before answering (minimal | low | medium | high). Empty = the model's default.
    // Less thinking = faster; check accuracy with `npm run eval:ai -w apps/api -- --thinking=low` first
    AI_THINKING_LEVEL: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["minimal", "low", "medium", "high"]).optional()),

    // --- Logins (M3) ---
    SESSION_DAYS: z.coerce.number().positive().default(7), // how long a login lasts
    // Demo logins for every role (see auth/demo-users.ts). Default: on, except in production
    DEMO_USERS: z.stringbool().optional(),
    DEMO_PASSWORD: z.string().min(8).default("demo-pass-123"),
  })
  // A public deployment must never use the well-known dev secrets
  .refine((env) => env.NODE_ENV !== "production" || env.VENDOR_API_KEY !== DEV_VENDOR_KEY, {
    message: "Set a real VENDOR_API_KEY in production",
    path: ["VENDOR_API_KEY"],
  });

export type Config = Omit<z.infer<typeof EnvSchema>, "DEMO_USERS"> & {
  corsOrigins: string[];
  DEMO_USERS: boolean;
  /** Cookies get the Secure flag (HTTPS only) in production */
  secureCookies: boolean;
};

/** Read and validate the environment. Throws a readable error if anything is wrong. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);

  if (!parsed.success) {
    // List every bad variable at once, instead of failing on the first one
    const problems = parsed.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment variables:\n${problems}`);
  }

  return {
    ...parsed.data,
    DEMO_USERS: parsed.data.DEMO_USERS ?? parsed.data.NODE_ENV !== "production",
    secureCookies: parsed.data.NODE_ENV === "production",
    PGLITE_DIR: parsed.data.PGLITE_DIR === "memory://" ? "memory://" : resolve(parsed.data.PGLITE_DIR),
    corsOrigins: parsed.data.CORS_ORIGINS.split(",").map((origin) => origin.trim()),
  };
}
