CREATE TYPE "public"."usage_kind" AS ENUM('run', 'model_test', 'discovery');--> statement-breakpoint
CREATE TABLE "usage_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid,
	"user_id" text NOT NULL,
	"kind" "usage_kind" NOT NULL,
	"source_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer NOT NULL,
	"output_tokens" integer NOT NULL,
	"month" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_prices" (
	"organization_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"input_per_million" double precision NOT NULL,
	"output_per_million" double precision NOT NULL,
	"currency" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_prices_organization_id_provider_model_pk" PRIMARY KEY("organization_id","provider","model")
);
--> statement-breakpoint
ALTER TABLE "usage_entries" ADD CONSTRAINT "usage_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_entries" ADD CONSTRAINT "usage_entries_workspace_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspaces"("organization_id","id") ON DELETE set null ("workspace_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_prices" ADD CONSTRAINT "usage_prices_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "usage_entries_source_unique" ON "usage_entries" USING btree ("source_id","provider","model");--> statement-breakpoint
CREATE INDEX "usage_entries_month_index" ON "usage_entries" USING btree ("organization_id","month");--> statement-breakpoint
INSERT INTO "usage_entries" ("organization_id", "workspace_id", "user_id", "kind", "source_id", "provider", "model", "input_tokens", "output_tokens", "month", "created_at")
SELECT r."organization_id", r."workspace_id", r."author_user_id", 'run', r."id", coalesce(r."provider", ''), coalesce(r."model", ''), r."input_tokens", r."output_tokens", to_char(r."created_at" AT TIME ZONE w."time_zone", 'YYYY-MM'), r."created_at"
FROM "agent_runs" r JOIN "workspaces" w ON w."id" = r."workspace_id"
WHERE r."input_tokens" + r."output_tokens" > 0;
