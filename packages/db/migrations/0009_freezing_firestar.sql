CREATE TYPE "public"."feedback_reason" AS ENUM('definition', 'table_filter', 'missing', 'other');--> statement-breakpoint
CREATE TYPE "public"."feedback_verdict" AS ENUM('right', 'wrong');--> statement-breakpoint
CREATE TYPE "public"."knowledge_confidence" AS ENUM('low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "public"."knowledge_discovery_status" AS ENUM('queued', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."knowledge_origin" AS ENUM('person', 'ai');--> statement-breakpoint
CREATE TYPE "public"."knowledge_state" AS ENUM('active', 'deprecated');--> statement-breakpoint
CREATE TYPE "public"."knowledge_status" AS ENUM('draft', 'pending', 'approved', 'rejected', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."knowledge_type" AS ENUM('table', 'relationship', 'term', 'rule', 'metric', 'query', 'quality', 'analysis');--> statement-breakpoint
CREATE TABLE "answer_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"author_user_id" text NOT NULL,
	"verdict" "feedback_verdict" NOT NULL,
	"reason" "feedback_reason",
	"note" text,
	"question" text,
	"closed_by_user_id" text,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_discoveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"data_source_id" uuid NOT NULL,
	"requested_by_user_id" text NOT NULL,
	"status" "knowledge_discovery_status" DEFAULT 'queued' NOT NULL,
	"progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"claim" uuid,
	"heartbeat_at" timestamp with time zone,
	"error_code" text,
	"error_message" text,
	"provider" text,
	"model" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "knowledge_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid,
	"data_source_id" uuid,
	"type" "knowledge_type" NOT NULL,
	"subject" text NOT NULL,
	"approved_version_id" uuid,
	"state" "knowledge_state" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_items_tenant_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "knowledge_items_scope_check" CHECK ("knowledge_items"."data_source_id" is null or "knowledge_items"."workspace_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "knowledge_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"status" "knowledge_status" DEFAULT 'draft' NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"table_references" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"origin" "knowledge_origin" NOT NULL,
	"author_user_id" text NOT NULL,
	"agent_run_id" uuid,
	"discovery_id" uuid,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"confidence" "knowledge_confidence",
	"reason" text,
	"impact" text,
	"reviewer_user_id" text,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"reviewer_edited" boolean DEFAULT false NOT NULL,
	"confirmed_by_user_id" text,
	"confirmed_at" timestamp with time zone,
	"confirmed_missing" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_versions_number_unique" UNIQUE("item_id","number")
);
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "context_knowledge_version_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "answer_feedback" ADD CONSTRAINT "answer_feedback_run_fk" FOREIGN KEY ("organization_id","workspace_id","run_id") REFERENCES "public"."agent_runs"("organization_id","workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_discoveries" ADD CONSTRAINT "knowledge_discoveries_data_source_fk" FOREIGN KEY ("organization_id","workspace_id","data_source_id") REFERENCES "public"."data_sources"("organization_id","workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_items" ADD CONSTRAINT "knowledge_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_items" ADD CONSTRAINT "knowledge_items_workspace_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspaces"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_items" ADD CONSTRAINT "knowledge_items_data_source_fk" FOREIGN KEY ("organization_id","workspace_id","data_source_id") REFERENCES "public"."data_sources"("organization_id","workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_versions" ADD CONSTRAINT "knowledge_versions_item_fk" FOREIGN KEY ("organization_id","item_id") REFERENCES "public"."knowledge_items"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "answer_feedback_member_unique" ON "answer_feedback" USING btree ("run_id","author_user_id");--> statement-breakpoint
CREATE INDEX "answer_feedback_workspace_index" ON "answer_feedback" USING btree ("workspace_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_discoveries_open_unique" ON "knowledge_discoveries" USING btree ("data_source_id") WHERE "knowledge_discoveries"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "knowledge_discoveries_latest_index" ON "knowledge_discoveries" USING btree ("data_source_id","created_at");--> statement-breakpoint
CREATE INDEX "knowledge_items_scope_index" ON "knowledge_items" USING btree ("organization_id","workspace_id","type");--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_versions_approved_unique" ON "knowledge_versions" USING btree ("item_id") WHERE "knowledge_versions"."status" = 'approved';--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_versions_open_unique" ON "knowledge_versions" USING btree ("item_id","origin") WHERE "knowledge_versions"."status" in ('draft', 'pending');--> statement-breakpoint
CREATE INDEX "knowledge_versions_organization_index" ON "knowledge_versions" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "knowledge_versions_agent_run_index" ON "knowledge_versions" USING btree ("agent_run_id");