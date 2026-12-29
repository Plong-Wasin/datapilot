CREATE TABLE "report_results" (
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"data_source_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"result_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"sql" text NOT NULL,
	"tables" jsonb NOT NULL,
	"columns" text NOT NULL,
	"rows" text NOT NULL,
	"truncated" boolean NOT NULL,
	CONSTRAINT "report_results_report_id_result_id_pk" PRIMARY KEY("report_id","result_id")
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"author_user_id" text NOT NULL,
	"title" text NOT NULL,
	"program" text NOT NULL,
	"time_zone" text DEFAULT 'UTC' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"refreshed_at" timestamp with time zone,
	"refreshed_by_user_id" text,
	CONSTRAINT "reports_tenant_unique" UNIQUE("organization_id","workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "report_results" ADD CONSTRAINT "report_results_report_fk" FOREIGN KEY ("organization_id","workspace_id","report_id") REFERENCES "public"."reports"("organization_id","workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_results" ADD CONSTRAINT "report_results_data_source_fk" FOREIGN KEY ("organization_id","workspace_id","data_source_id") REFERENCES "public"."data_sources"("organization_id","workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_workspace_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspaces"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reports_latest_index" ON "reports" USING btree ("workspace_id","created_at");