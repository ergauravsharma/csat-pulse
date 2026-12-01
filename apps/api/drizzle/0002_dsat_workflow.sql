CREATE TABLE "dsat_categories" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "dsat_categories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"parent_id" integer,
	"level" smallint NOT NULL,
	"code" text NOT NULL,
	"label_en" text NOT NULL,
	"label_ja" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "dsat_categories_parent_code_uq" UNIQUE NULLS NOT DISTINCT("parent_id","code")
);
--> statement-breakpoint
CREATE TABLE "dsat_events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "dsat_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"dsat_id" integer NOT NULL,
	"user_id" integer,
	"action" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dsats" ADD COLUMN "category_id" integer;--> statement-breakpoint
ALTER TABLE "dsats" ADD COLUMN "driver" text;--> statement-breakpoint
ALTER TABLE "dsats" ADD COLUMN "controllable" boolean;--> statement-breakpoint
ALTER TABLE "dsats" ADD COLUMN "root_cause" text;--> statement-breakpoint
ALTER TABLE "dsats" ADD COLUMN "coaching_note" text;--> statement-breakpoint
ALTER TABLE "dsats" ADD COLUMN "actioned_by_id" integer;--> statement-breakpoint
ALTER TABLE "dsats" ADD COLUMN "actioned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "dsats" ADD COLUMN "qa_status" text;--> statement-breakpoint
ALTER TABLE "dsats" ADD COLUMN "qa_by_id" integer;--> statement-breakpoint
ALTER TABLE "dsats" ADD COLUMN "qa_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "dsats" ADD COLUMN "qa_note" text;--> statement-breakpoint
ALTER TABLE "dsats" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "dsat_categories" ADD CONSTRAINT "dsat_categories_parent_id_dsat_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."dsat_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dsat_events" ADD CONSTRAINT "dsat_events_dsat_id_dsats_id_fk" FOREIGN KEY ("dsat_id") REFERENCES "public"."dsats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dsat_events" ADD CONSTRAINT "dsat_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dsat_events_dsat_idx" ON "dsat_events" USING btree ("dsat_id","created_at");--> statement-breakpoint
ALTER TABLE "dsats" ADD CONSTRAINT "dsats_category_id_dsat_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."dsat_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dsats" ADD CONSTRAINT "dsats_actioned_by_id_users_id_fk" FOREIGN KEY ("actioned_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dsats" ADD CONSTRAINT "dsats_qa_by_id_users_id_fk" FOREIGN KEY ("qa_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dsats_qa_idx" ON "dsats" USING btree ("qa_status");