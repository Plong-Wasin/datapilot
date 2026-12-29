CREATE TYPE "public"."feedback_reason" AS ENUM('definition', 'table_filter', 'missing', 'other');--> statement-breakpoint
CREATE TYPE "public"."feedback_verdict" AS ENUM('right', 'wrong');--> statement-breakpoint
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
ALTER TABLE "answer_feedback" ADD CONSTRAINT "answer_feedback_run_fk" FOREIGN KEY ("organization_id","workspace_id","run_id") REFERENCES "public"."agent_runs"("organization_id","workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "answer_feedback_member_unique" ON "answer_feedback" USING btree ("run_id","author_user_id");--> statement-breakpoint
CREATE INDEX "answer_feedback_workspace_index" ON "answer_feedback" USING btree ("workspace_id","updated_at");