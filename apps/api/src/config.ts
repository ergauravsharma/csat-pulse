/**
 * All settings come from environment variables, checked ONCE at startup.
 *
 * v1/v2 lesson: secrets lived in a committed .env and config.json, and a
 * missing variable only showed up as a crash deep inside a request. Here:
 *   - .env is git-ignored; .env.example documents every variable
 *   - zod validates the values, so a typo fails at startup with a clear message
 */
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  // z.coerce turns the string "4000" from the environment into the number 4000
  API_PORT: z.coerce.number().int().positive().default(4000),
  // Comma-separated list of front-end origins allowed to call the API
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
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
    corsOrigins: parsed.data.CORS_ORIGINS.split(",").map((origin) => origin.trim()),
  };
}
