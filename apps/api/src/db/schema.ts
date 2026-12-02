/**
 * Database tables (Drizzle ORM). Change this file, then run
 * `npm run db:generate -w apps/api` to create a migration in apps/api/drizzle/.
 * Migrations run automatically when the API starts.
 *
 * Column names are written out in snake_case so the SQL is easy to read
 * in any database tool; the TypeScript names are camelCase.
 */
import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, smallint, text, timestamp, unique, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";

/** timestamptz = timestamp WITH time zone: always stored in UTC, no ambiguity */
const time = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

// ---------------------------------------------------------------------------
// Roster: synced from the vendor's /v1/roster on every poll
// ---------------------------------------------------------------------------

export const sites = pgTable("sites", {
  code: text("code").primaryKey(), // e.g. "MNL"
  name: text("name").notNull(),
  city: text("city").notNull(),
  timezone: text("timezone").notNull(),
  updatedAt: time("updated_at").notNull().defaultNow(),
});

export const managers = pgTable("managers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  siteCode: text("site_code").notNull().references(() => sites.code),
  updatedAt: time("updated_at").notNull().defaultNow(),
});

export const agents = pgTable("agents", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  siteCode: text("site_code").notNull().references(() => sites.code),
  managerId: text("manager_id").notNull().references(() => managers.id),
  updatedAt: time("updated_at").notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Survey responses: ONE ROW PER SUPPORT CASE (case_id is the primary key).
// A resubmitted survey updates the row instead of adding a second one.
// ---------------------------------------------------------------------------

export const surveyResponses = pgTable(
  "survey_responses",
  {
    caseId: text("case_id").primaryKey(),
    surveyId: text("survey_id").notNull(), // the latest survey for this case
    respondedAt: time("responded_at").notNull(),
    channel: text("channel").notNull(),
    product: text("product").notNull(),
    language: text("language").notNull(),
    // No foreign key on agent_id on purpose: a survey can arrive before the
    // roster knows the agent (new hire). We keep it and fill site/manager later.
    agentId: text("agent_id").notNull(),
    // Snapshot of the agent's site and manager WHEN the survey came in, so
    // history stays correct if the agent moves teams later
    siteCode: text("site_code"),
    managerId: text("manager_id"),
    csat: smallint("csat").notNull(),
    ces: smallint("ces").notNull(),
    fcr: boolean("fcr").notNull(),
    comment: text("comment"),
    isDsat: boolean("is_dsat").notNull(),
    // How many different surveys we've received for this case (2+ = resubmitted)
    submissions: integer("submissions").notNull().default(1),
    source: text("source").notNull(), // "api" or "csv"
    firstSeenAt: time("first_seen_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    // Indexes for the questions we'll ask most: "by time", "by site over time", "by agent"
    index("survey_responses_responded_at_idx").on(t.respondedAt),
    index("survey_responses_site_time_idx").on(t.siteCode, t.respondedAt),
    index("survey_responses_agent_idx").on(t.agentId),
    // M5: manager dashboards filter by manager over time
    index("survey_responses_manager_time_idx").on(t.managerId, t.respondedAt),
  ],
);

// ---------------------------------------------------------------------------
// DSAT categories (M4): a 3-level tree, English + Japanese labels
//   level 1 = driver (the 7 DSAT_DRIVERS, fixed codes)
//   level 2 = reason       e.g. Billing > Charged twice
//   level 3 = sub-reason   (optional)
// v2 had the same 3 levels with EN + JA lists; here admins edit them in the app.
// Categories are switched off, never deleted, so old DSATs keep their labels.
// ---------------------------------------------------------------------------

export const dsatCategories = pgTable(
  "dsat_categories",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    // AnyPgColumn: a table pointing at itself needs this hint for TypeScript
    parentId: integer("parent_id").references((): AnyPgColumn => dsatCategories.id),
    level: smallint("level").notNull(), // 1, 2 or 3
    code: text("code").notNull(), // stable id for code and reports, e.g. "double_charge"
    labelEn: text("label_en").notNull(),
    labelJa: text("label_ja").notNull(),
    active: boolean("active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  // Codes only need to be unique among siblings ("other" can exist under several parents)
  (t) => [unique("dsat_categories_parent_code_uq").on(t.parentId, t.code).nullsNotDistinct()],
);

// ---------------------------------------------------------------------------
// DSATs: one per dissatisfied case, routed to the agent's manager.
// M4 adds the workflow:  open -> in_review -> actioned -> QA approved
//                                    ^-------- QA returned --'
// ---------------------------------------------------------------------------

export const dsats = pgTable(
  "dsats",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    caseId: text("case_id")
      .notNull()
      .unique() // one DSAT per case, however many times it's resubmitted
      .references(() => surveyResponses.caseId),
    status: text("status").notNull().default("open"), // see DSAT_STATUSES in @csat-pulse/shared
    assignedManagerId: text("assigned_manager_id"),

    // --- What the manager found (M4) ---
    categoryId: integer("category_id").references(() => dsatCategories.id), // deepest category picked
    driver: text("driver"), // level-1 code of that category, kept here for fast reports (M5) and the AI eval (M7)
    controllable: boolean("controllable"), // could the agent have prevented it?
    rootCause: text("root_cause"),
    coachingNote: text("coaching_note"),
    actionedById: integer("actioned_by_id").references(() => users.id),
    actionedAt: time("actioned_at"),

    // --- QA review (M4) ---
    qaStatus: text("qa_status"), // null until actioned, then pending | approved | returned
    qaById: integer("qa_by_id").references(() => users.id),
    qaAt: time("qa_at"),
    qaNote: text("qa_note"),

    // Optimistic locking: every change adds 1. A save must send the version it
    // started from; if someone else saved in between, it's refused (409)
    // instead of silently overwriting their work.
    version: integer("version").notNull().default(1),

    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("dsats_status_idx").on(t.status),
    index("dsats_manager_idx").on(t.assignedManagerId),
    index("dsats_qa_idx").on(t.qaStatus),
    // M6 fix library: two GIN indexes on what managers wrote, one per kind of search.
    // Each is built on the exact expression the search uses (it must match to be used).
    //   1. full-text (words, "refunds" = "refund")
    index("dsats_fix_search_idx").using("gin", sql`to_tsvector('english', coalesce(${t.rootCause}, '') || ' ' || coalesce(${t.coachingNote}, ''))`),
    //   2. trigrams (any substring: Japanese, partial words). Needs the pg_trgm extension (migration 0004)
    index("dsats_fix_substring_idx").using("gin", sql`(coalesce(${t.rootCause}, '') || ' ' || coalesce(${t.coachingNote}, '')) gin_trgm_ops`),
  ],
);

/**
 * Audit trail: one row per thing that happened to a DSAT (started, saved,
 * actioned, approved, returned...). Never updated or deleted, so "who
 * changed this and when?" always has an answer.
 */
export const dsatEvents = pgTable(
  "dsat_events",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    dsatId: integer("dsat_id")
      .notNull()
      .references(() => dsats.id),
    userId: integer("user_id").references(() => users.id), // null = the system (ingestion)
    action: text("action").notNull(),
    note: text("note"),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (t) => [index("dsat_events_dsat_idx").on(t.dsatId, t.createdAt)],
);

// ---------------------------------------------------------------------------
// Ingestion runs: a log of every poll / backfill / CSV import
// ---------------------------------------------------------------------------

export const ingestionRuns = pgTable(
  "ingestion_runs",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    kind: text("kind").notNull(), // poll | backfill | csv
    status: text("status").notNull(), // running | succeeded | failed
    startedAt: time("started_at").notNull().defaultNow(),
    finishedAt: time("finished_at"),
    since: time("since"),
    until: time("until"),
    highWatermark: time("high_watermark"),
    pages: integer("pages").notNull().default(0),
    fetched: integer("fetched").notNull().default(0),
    inserted: integer("inserted").notNull().default(0),
    updated: integer("updated").notNull().default(0),
    unchanged: integer("unchanged").notNull().default(0),
    rejected: integer("rejected").notNull().default(0),
    newDsats: integer("new_dsats").notNull().default(0),
    withdrawnDsats: integer("withdrawn_dsats").notNull().default(0),
    retries: integer("retries").notNull().default(0),
    error: text("error"),
  },
  (t) => [index("ingestion_runs_kind_status_idx").on(t.kind, t.status, t.startedAt)],
);

// ---------------------------------------------------------------------------
// Users and sessions (M3)
// ---------------------------------------------------------------------------

export const users = pgTable(
  "users",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    email: text("email").notNull().unique(), // stored lower-case, so login ignores capitals
    name: text("name").notNull(),
    // "scrypt$N$r$p$salt$hash": never the password itself (see auth/passwords.ts)
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull(), // see ROLES in @csat-pulse/shared
    siteCode: text("site_code").references(() => sites.code), // null = admin (all sites)
    managerId: text("manager_id").references(() => managers.id), // set for managers: their team
    active: boolean("active").notNull().default(true), // false = can't log in, sessions stop working
    isDemo: boolean("is_demo").notNull().default(false), // created by the demo seeder
    createdAt: time("created_at").notNull().defaultNow(),
    lastLoginAt: time("last_login_at"),
  },
  (t) => [index("users_site_idx").on(t.siteCode)],
);

/**
 * One row per logged-in browser. The cookie holds a random token; we store
 * only its SHA-256 hash, so a leaked database can't be used to log in.
 * Deleting the row logs that browser out immediately.
 */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(), // sha256(token), hex
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: time("created_at").notNull().defaultNow(),
    expiresAt: time("expires_at").notNull(),
    lastSeenAt: time("last_seen_at").notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)],
);

// ---------------------------------------------------------------------------
// Email outbox (M6): the "transactional outbox" pattern.
//
// When QA approves a DSAT we do NOT call the mail server inside the request.
// We insert a row here IN THE SAME TRANSACTION as the approval. Either both
// happen or neither does, so an approval can't be lost because email was
// down, and an email can't go out for an approval that was rolled back.
// A background sender (emails/sender.ts) delivers pending rows, with retries.
// ---------------------------------------------------------------------------

export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    kind: text("kind").notNull(), // "dsat_coaching" for now
    dsatId: integer("dsat_id").references(() => dsats.id),
    toEmail: text("to_email").notNull(),
    toName: text("to_name").notNull(),
    ccEmail: text("cc_email"), // the agent's manager
    language: text("language").notNull(), // en | ja
    subject: text("subject").notNull(),
    textBody: text("text_body").notNull(),
    htmlBody: text("html_body").notNull(),
    status: text("status").notNull().default("pending"), // pending | sent | failed
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: time("next_attempt_at").notNull().defaultNow(), // retries wait longer each time
    createdAt: time("created_at").notNull().defaultNow(),
    sentAt: time("sent_at"),
  },
  (t) => [
    // Idempotency: one coaching email per DSAT, enforced by the database
    uniqueIndex("email_outbox_kind_dsat_idx").on(t.kind, t.dsatId),
    // The sender's question: "what is due?"
    index("email_outbox_due_idx").on(t.status, t.nextAttemptAt),
  ],
);

// ---------------------------------------------------------------------------
// AI (M7)
// ---------------------------------------------------------------------------

/**
 * Every request sent to the model, successful or not. Three jobs:
 *   1. the daily budget: "how many calls today?" (the free tier is small)
 *   2. troubleshooting: what failed, how slow was it
 *   3. cost: tokens in and out
 */
export const aiCalls = pgTable(
  "ai_calls",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    purpose: text("purpose").notNull(), // suggest | themes
    model: text("model").notNull(),
    status: text("status").notNull(), // ok | invalid | quota | timeout | error
    items: integer("items").notNull().default(1), // DSATs in this one call (batching)
    latencyMs: integer("latency_ms").notNull(),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    error: text("error"),
    userId: integer("user_id").references(() => users.id),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (t) => [index("ai_calls_created_idx").on(t.createdAt)],
);

/**
 * Category suggestions, one per DSAT per source (rules / gemini). Kept so we
 * can later compare them with what the manager actually chose (accuracy).
 */
export const aiSuggestions = pgTable(
  "ai_suggestions",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    dsatId: integer("dsat_id")
      .notNull()
      .references(() => dsats.id),
    source: text("source").notNull(), // rules | gemini
    categoryId: integer("category_id").references(() => dsatCategories.id), // null = no idea
    driver: text("driver"),
    confidence: text("confidence").notNull(), // high | medium | low
    reason: text("reason").notNull(),
    model: text("model"), // the Gemini model, or the rules version
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("ai_suggestions_dsat_source_idx").on(t.dsatId, t.source)],
);

/** Weekly themes, one per scope ("all", "site:MNL", "team:M-MNL-1") per week */
export const weeklyThemes = pgTable(
  "weekly_themes",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    scopeKey: text("scope_key").notNull(),
    weekStart: text("week_start").notNull(), // YYYY-MM-DD (a Monday, UTC)
    source: text("source").notNull(), // rules | gemini
    model: text("model"),
    content: jsonb("content").notNull(), // the WeeklyThemes object shown on the page
    createdById: integer("created_by_id").references(() => users.id),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("weekly_themes_scope_week_idx").on(t.scopeKey, t.weekStart)],
);
