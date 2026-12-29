CREATE TYPE "public"."model_provider" AS ENUM('anthropic', 'openai', 'gemini', 'openrouter', 'ollama');--> statement-breakpoint
CREATE TYPE "public"."model_task" AS ENUM('analysis', 'title', 'discovery', 'refinement');--> statement-breakpoint
CREATE TABLE "model_choices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid,
	"task" "model_task",
	"position" integer NOT NULL,
	"connection_id" uuid,
	"platform_provider" "model_provider",
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_choices_position_unique" UNIQUE NULLS NOT DISTINCT("organization_id","workspace_id","task","position"),
	CONSTRAINT "model_choices_one_access_check" CHECK (("model_choices"."connection_id" is null) <> ("model_choices"."platform_provider" is null))
);
--> statement-breakpoint
CREATE TABLE "provider_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"provider" "model_provider" NOT NULL,
	"base_url" text,
	"key_ciphertext" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_connections_tenant_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
ALTER TABLE "model_choices" ADD CONSTRAINT "model_choices_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_choices" ADD CONSTRAINT "model_choices_workspace_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspaces"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_choices" ADD CONSTRAINT "model_choices_connection_fk" FOREIGN KEY ("organization_id","connection_id") REFERENCES "public"."provider_connections"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_connections" ADD CONSTRAINT "provider_connections_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;