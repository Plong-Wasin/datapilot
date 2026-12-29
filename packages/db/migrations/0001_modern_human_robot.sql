CREATE TYPE "public"."connector_type" AS ENUM('postgresql', 'sqlserver');--> statement-breakpoint
CREATE TYPE "public"."data_source_status" AS ENUM('untested', 'ready', 'write_capable', 'failed');--> statement-breakpoint
CREATE TYPE "public"."model_sharing" AS ENUM('schema_only', 'schema_and_results');--> statement-breakpoint
CREATE TYPE "public"."schema_sync_status" AS ENUM('queued', 'running', 'succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."tls_mode" AS ENUM('verify', 'unverified', 'off');--> statement-breakpoint
CREATE TYPE "public"."query_outcome" AS ENUM('running', 'succeeded', 'failed', 'refused');--> statement-breakpoint
CREATE TABLE "allowed_tables" (
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"data_source_id" uuid NOT NULL,
	"schema_name" text NOT NULL,
	"table_name" text NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "allowed_tables_name_unique" UNIQUE("data_source_id","schema_name","table_name")
);
--> statement-breakpoint
CREATE TABLE "data_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type" "connector_type" NOT NULL,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"database_name" text NOT NULL,
	"user_name" text NOT NULL,
	"password_ciphertext" text NOT NULL,
	"tls" "tls_mode" NOT NULL,
	"ca" text,
	"model_sharing" "model_sharing" NOT NULL,
	"status" "data_source_status" DEFAULT 'untested' NOT NULL,
	"tested_at" timestamp with time zone,
	"test_code" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "data_sources_tenant_unique" UNIQUE("organization_id","workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "schema_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"data_source_id" uuid NOT NULL,
	"objects" jsonb NOT NULL,
	"difference" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "schema_syncs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"data_source_id" uuid NOT NULL,
	"requested_by_user_id" text NOT NULL,
	"status" "schema_sync_status" DEFAULT 'queued' NOT NULL,
	"claim" uuid,
	"heartbeat_at" timestamp with time zone,
	"error_code" text,
	"error_message" text,
	"snapshot_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "query_executions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"data_source_id" uuid NOT NULL,
	"actor_user_id" text NOT NULL,
	"sql" text NOT NULL,
	"tables" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"outcome" "query_outcome" DEFAULT 'running' NOT NULL,
	"error_code" text,
	"error_message" text,
	"duration_ms" integer,
	"row_count" integer,
	"truncated" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "query_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"data_source_id" uuid NOT NULL,
	"execution_id" uuid NOT NULL,
	"actor_user_id" text NOT NULL,
	"tables" jsonb NOT NULL,
	"columns" text NOT NULL,
	"rows" text NOT NULL,
	"truncated" boolean NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "query_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"data_source_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "allowed_tables" ADD CONSTRAINT "allowed_tables_data_source_fk" FOREIGN KEY ("organization_id","workspace_id","data_source_id") REFERENCES "public"."data_sources"("organization_id","workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_sources" ADD CONSTRAINT "data_sources_workspace_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspaces"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schema_snapshots" ADD CONSTRAINT "schema_snapshots_data_source_fk" FOREIGN KEY ("organization_id","workspace_id","data_source_id") REFERENCES "public"."data_sources"("organization_id","workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schema_syncs" ADD CONSTRAINT "schema_syncs_data_source_fk" FOREIGN KEY ("organization_id","workspace_id","data_source_id") REFERENCES "public"."data_sources"("organization_id","workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_executions" ADD CONSTRAINT "query_executions_data_source_fk" FOREIGN KEY ("organization_id","workspace_id","data_source_id") REFERENCES "public"."data_sources"("organization_id","workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_results" ADD CONSTRAINT "query_results_execution_id_query_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."query_executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_results" ADD CONSTRAINT "query_results_data_source_fk" FOREIGN KEY ("organization_id","workspace_id","data_source_id") REFERENCES "public"."data_sources"("organization_id","workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_slots" ADD CONSTRAINT "query_slots_data_source_fk" FOREIGN KEY ("organization_id","workspace_id","data_source_id") REFERENCES "public"."data_sources"("organization_id","workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "schema_snapshots_latest_index" ON "schema_snapshots" USING btree ("data_source_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "schema_syncs_open_unique" ON "schema_syncs" USING btree ("data_source_id") WHERE "schema_syncs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "schema_syncs_latest_index" ON "schema_syncs" USING btree ("data_source_id","created_at");--> statement-breakpoint
CREATE INDEX "query_executions_latest_index" ON "query_executions" USING btree ("data_source_id","created_at");--> statement-breakpoint
CREATE INDEX "query_results_expiry_index" ON "query_results" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "query_slots_data_source_index" ON "query_slots" USING btree ("data_source_id");