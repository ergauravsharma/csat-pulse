/**
 * Opens the database and brings its tables up to date.
 *
 * Two ways to run, same code and same SQL:
 *   - DATABASE_URL set   -> a real Postgres server (CI, production, Docker, Neon)
 *   - DATABASE_URL empty -> PGlite: real Postgres compiled to WebAssembly, running
 *                           INSIDE the API process and saving to data/pglite/.
 *                           Nothing to install, no Docker, ~100 MB of memory.
 *                           Great for a laptop; one process at a time only.
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import pg from "pg";
import * as schema from "./schema.js";

/** The database handle the rest of the app uses. Both drivers fit this type. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface Database {
  db: Db;
  kind: "postgres" | "pglite";
  /** Quick "can we talk to the database?" check for /api/health */
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export interface DatabaseOptions {
  /** postgres://... to use a real server; empty to use PGlite */
  databaseUrl?: string;
  /** Folder for PGlite's files, or "memory://" for a throwaway in-memory database (tests) */
  pgliteDir: string;
  /** Folder with the SQL migrations (apps/api/drizzle) */
  migrationsDir: string;
}

export async function openDatabase(options: DatabaseOptions): Promise<Database> {
  const migrationsFolder = resolve(options.migrationsDir);

  if (options.databaseUrl) {
    // A pool keeps a few connections open and reuses them
    const pool = new pg.Pool({ connectionString: options.databaseUrl, max: 5 });
    const db = drizzlePg(pool, { schema });
    try {
      await migratePg(db, { migrationsFolder });
    } catch (error) {
      await pool.end();
      throw new Error(
        `Could not connect to / migrate DATABASE_URL (${(error as Error).message}). ` +
          "Is the Postgres server running? Leave DATABASE_URL empty to use the built-in PGlite instead.",
      );
    }
    return { db, kind: "postgres", ping: () => ping(db), close: () => pool.end() };
  }

  // PGlite: "memory://" stays in RAM; anything else is a folder on disk
  const inMemory = options.pgliteDir === "memory://";
  if (!inMemory) mkdirSync(options.pgliteDir, { recursive: true });
  // pg_trgm (M6): trigram indexes make substring search (ILIKE '%...%') fast. A real
  // Postgres server has it built in; PGlite loads it as an add-on.
  const extensions = { pg_trgm };
  const client = inMemory ? new PGlite({ extensions }) : new PGlite(resolve(options.pgliteDir), { extensions });
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder });
  return { db, kind: "pglite", ping: () => ping(db), close: () => client.close() };
}

async function ping(db: Db): Promise<boolean> {
  try {
    await db.execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}
