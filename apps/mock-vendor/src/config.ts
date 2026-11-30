/**
 * Mock vendor settings, from environment variables (validated at startup,
 * same approach as the API's config.ts).
 */
import { z } from "zod";

export const DEV_API_KEY = "dev-vendor-key";

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    VENDOR_PORT: z.coerce.number().int().positive().default(4010),
    // The key clients must send as "Authorization: Bearer <key>"
    VENDOR_API_KEY: z.string().min(8).default(DEV_API_KEY),
    // Same seed = same fake data
    VENDOR_SEED: z.coerce.number().int().default(42),
    VENDOR_HISTORY_SURVEYS: z.coerce.number().int().nonnegative().default(5000),
    VENDOR_HISTORY_MONTHS: z.coerce.number().positive().default(6),
    // Where history ends and the live feed begins. Default: today 00:00 UTC,
    // so restarts on the same day give identical data. Set a date to pin it.
    VENDOR_HISTORY_END: z.iso.datetime().optional(),
    // Average seconds between live surveys (0 = no live surveys)
    VENDOR_NEW_SURVEY_EVERY_SECONDS: z.coerce.number().nonnegative().default(300),
    // Share of API calls that fail with 503, to test the ingestion job's retries (0..1)
    VENDOR_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
  })
  // Never run a public deployment with the well-known dev key
  .refine((env) => env.NODE_ENV !== "production" || env.VENDOR_API_KEY !== DEV_API_KEY, {
    message: "Set a real VENDOR_API_KEY in production",
    path: ["VENDOR_API_KEY"],
  });

export type VendorConfig = z.infer<typeof EnvSchema> & { historyEnd: Date };

export function loadVendorConfig(env: NodeJS.ProcessEnv = process.env, now = new Date()): VendorConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid mock vendor environment variables:\n${problems}`);
  }

  // Today at 00:00 UTC
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const historyEnd = parsed.data.VENDOR_HISTORY_END ? new Date(parsed.data.VENDOR_HISTORY_END) : todayUtc;

  return { ...parsed.data, historyEnd };
}
