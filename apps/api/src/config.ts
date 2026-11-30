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

export const DEV_ADMIN_TOKEN = "dev-admin-token";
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
    // Needed for "run now", backfill and CSV upload until real logins arrive in M3
    INGEST_ADMIN_TOKEN: z.string().min(8).default(DEV_ADMIN_TOKEN),
  })
  // A public deployment must never use the well-known dev secrets
  .refine((env) => env.NODE_ENV !== "production" || env.INGEST_ADMIN_TOKEN !== DEV_ADMIN_TOKEN, {
    message: "Set a real INGEST_ADMIN_TOKEN in production",
    path: ["INGEST_ADMIN_TOKEN"],
  })
  .refine((env) => env.NODE_ENV !== "production" || env.VENDOR_API_KEY !== DEV_VENDOR_KEY, {
    message: "Set a real VENDOR_API_KEY in production",
    path: ["VENDOR_API_KEY"],
  });

export type Config = z.infer<typeof EnvSchema> & { corsOrigins: string[] };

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
    PGLITE_DIR: parsed.data.PGLITE_DIR === "memory://" ? "memory://" : resolve(parsed.data.PGLITE_DIR),
    corsOrigins: parsed.data.CORS_ORIGINS.split(",").map((origin) => origin.trim()),
  };
}
