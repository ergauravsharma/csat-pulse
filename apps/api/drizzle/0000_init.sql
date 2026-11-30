CREATE TABLE "agents" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"site_code" text NOT NULL,
	"manager_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dsats" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "dsats_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"case_id" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"assigned_manager_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dsats_case_id_unique" UNIQUE("case_id")
);
--> statement-breakpoint
CREATE TABLE "ingestion_runs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ingestion_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"since" timestamp with time zone,
	"until" timestamp with time zone,
	"high_watermark" timestamp with time zone,
	"pages" integer DEFAULT 0 NOT NULL,
	"fetched" integer DEFAULT 0 NOT NULL,
	"inserted" integer DEFAULT 0 NOT NULL,
	"updated" integer DEFAULT 0 NOT NULL,
	"unchanged" integer DEFAULT 0 NOT NULL,
	"rejected" integer DEFAULT 0 NOT NULL,
	"new_dsats" integer DEFAULT 0 NOT NULL,
	"withdrawn_dsats" integer DEFAULT 0 NOT NULL,
	"retries" integer DEFAULT 0 NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "managers" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"site_code" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sites" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"city" text NOT NULL,
	"timezone" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "survey_responses" (
	"case_id" text PRIMARY KEY NOT NULL,
	"survey_id" text NOT NULL,
	"responded_at" timestamp with time zone NOT NULL,
	"channel" text NOT NULL,
	"product" text NOT NULL,
	"language" text NOT NULL,
	"agent_id" text NOT NULL,
	"site_code" text,
	"manager_id" text,
	"csat" smallint NOT NULL,
	"ces" smallint NOT NULL,
	"fcr" boolean NOT NULL,
	"comment" text,
	"is_dsat" boolean NOT NULL,
	"submissions" integer DEFAULT 1 NOT NULL,
	"source" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_site_code_sites_code_fk" FOREIGN KEY ("site_code") REFERENCES "public"."sites"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_manager_id_managers_id_fk" FOREIGN KEY ("manager_id") REFERENCES "public"."managers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dsats" ADD CONSTRAINT "dsats_case_id_survey_responses_case_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."survey_responses"("case_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "managers" ADD CONSTRAINT "managers_site_code_sites_code_fk" FOREIGN KEY ("site_code") REFERENCES "public"."sites"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dsats_status_idx" ON "dsats" USING btree ("status");--> statement-breakpoint
CREATE INDEX "dsats_manager_idx" ON "dsats" USING btree ("assigned_manager_id");--> statement-breakpoint
CREATE INDEX "ingestion_runs_kind_status_idx" ON "ingestion_runs" USING btree ("kind","status","started_at");--> statement-breakpoint
CREATE INDEX "survey_responses_responded_at_idx" ON "survey_responses" USING btree ("responded_at");--> statement-breakpoint
CREATE INDEX "survey_responses_site_time_idx" ON "survey_responses" USING btree ("site_code","responded_at");--> statement-breakpoint
CREATE INDEX "survey_responses_agent_idx" ON "survey_responses" USING btree ("agent_id");