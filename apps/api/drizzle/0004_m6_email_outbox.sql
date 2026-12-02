-- pg_trgm: trigram indexes for fast substring search (fix library). Built into Postgres; PGlite loads it in db/client.ts
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE TABLE "email_outbox" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "email_outbox_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"dsat_id" integer,
	"to_email" text NOT NULL,
	"to_name" text NOT NULL,
	"cc_email" text,
	"language" text NOT NULL,
	"subject" text NOT NULL,
	"text_body" text NOT NULL,
	"html_body" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_dsat_id_dsats_id_fk" FOREIGN KEY ("dsat_id") REFERENCES "public"."dsats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_outbox_kind_dsat_idx" ON "email_outbox" USING btree ("kind","dsat_id");--> statement-breakpoint
CREATE INDEX "email_outbox_due_idx" ON "email_outbox" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "dsats_fix_search_idx" ON "dsats" USING gin (to_tsvector('english', coalesce("root_cause", '') || ' ' || coalesce("coaching_note", '')));--> statement-breakpoint
CREATE INDEX "dsats_fix_substring_idx" ON "dsats" USING gin ((coalesce("root_cause", '') || ' ' || coalesce("coaching_note", '')) gin_trgm_ops);