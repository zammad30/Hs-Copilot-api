CREATE TABLE "agent_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"classification_id" uuid NOT NULL,
	"steps" jsonb NOT NULL,
	"question" jsonb,
	"error" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_runs_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "agent_runs_steps_shape" CHECK (jsonb_typeof("agent_runs"."steps") = 'array'),
	CONSTRAINT "agent_runs_question_error_shape" CHECK (("agent_runs"."question" is null or jsonb_typeof("agent_runs"."question") = 'object') and ("agent_runs"."error" is null or jsonb_typeof("agent_runs"."error") = 'object'))
);
--> statement-breakpoint
CREATE TABLE "classification_audit_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"classification_id" uuid NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "classification_audit_entries_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"at" timestamp with time zone NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"detail" text NOT NULL,
	CONSTRAINT "classification_audit_entries_action_valid" CHECK ("classification_audit_entries"."action" in ('created', 'details_confirmed', 'research_completed', 'approved', 'overridden', 'rejected', 'info_requested', 'undone')),
	CONSTRAINT "classification_audit_entries_actor_length" CHECK (char_length("classification_audit_entries"."actor") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "classifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"description" text NOT NULL,
	"sku" text,
	"material" text,
	"intended_use" text,
	"origin" text,
	"jurisdiction" text NOT NULL,
	"suggested_code" text DEFAULT '' NOT NULL,
	"final_code" text,
	"overridden" boolean DEFAULT false NOT NULL,
	"confidence" numeric(4, 1) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"path" jsonb,
	"model_version" text,
	"model_is_sample" boolean,
	"created_by" text NOT NULL,
	"prev_status" text,
	"prev_final_code" text,
	"prev_overridden" boolean,
	"prev_path" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "classifications_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "classifications_description_length" CHECK (char_length("classifications"."description") between 1 and 1000),
	CONSTRAINT "classifications_sku_length" CHECK ("classifications"."sku" is null or char_length("classifications"."sku") between 1 and 100),
	CONSTRAINT "classifications_attributes_length" CHECK (("classifications"."material" is null or char_length("classifications"."material") between 1 and 200) and ("classifications"."intended_use" is null or char_length("classifications"."intended_use") between 1 and 200) and ("classifications"."origin" is null or char_length("classifications"."origin") between 1 and 200)),
	CONSTRAINT "classifications_jurisdiction_valid" CHECK ("classifications"."jurisdiction" in ('US_HTS', 'EU_CN', 'UK_UKGT', 'CA_CCT', 'AU_WT', 'TR_GTIP')),
	CONSTRAINT "classifications_status_valid" CHECK ("classifications"."status" in ('approved', 'rejected', 'needs_review', 'pending')),
	CONSTRAINT "classifications_suggested_code_format" CHECK ("classifications"."suggested_code" = '' or "classifications"."suggested_code" ~ '^[0-9]{6,12}$'),
	CONSTRAINT "classifications_final_code_format" CHECK ("classifications"."final_code" is null or "classifications"."final_code" ~ '^[0-9]{6,12}$'),
	CONSTRAINT "classifications_prev_final_code_format" CHECK ("classifications"."prev_final_code" is null or "classifications"."prev_final_code" ~ '^[0-9]{6,12}$'),
	CONSTRAINT "classifications_confidence_range" CHECK ("classifications"."confidence" between 0 and 100),
	CONSTRAINT "classifications_json_shapes" CHECK (jsonb_typeof("classifications"."candidates") = 'array' and jsonb_typeof("classifications"."evidence") = 'array' and ("classifications"."path" is null or jsonb_typeof("classifications"."path") = 'array') and ("classifications"."prev_path" is null or jsonb_typeof("classifications"."prev_path") = 'array')),
	CONSTRAINT "classifications_undo_snapshot" CHECK (("classifications"."prev_status" is null and "classifications"."prev_overridden" is null and "classifications"."prev_final_code" is null and "classifications"."prev_path" is null) or ("classifications"."prev_status" is not null and "classifications"."prev_status" in ('approved', 'rejected', 'needs_review', 'pending') and "classifications"."prev_overridden" is not null)),
	CONSTRAINT "classifications_model_in_step" CHECK (("classifications"."model_version" is null) = ("classifications"."model_is_sample" is null))
);
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_classification_fkey" FOREIGN KEY ("workspace_id","classification_id") REFERENCES "public"."classifications"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "classification_audit_entries" ADD CONSTRAINT "classification_audit_entries_classification_fkey" FOREIGN KEY ("workspace_id","classification_id") REFERENCES "public"."classifications"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "classifications" ADD CONSTRAINT "classifications_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_runs_classification_idx" ON "agent_runs" USING btree ("classification_id");--> statement-breakpoint
CREATE INDEX "classification_audit_entries_order_idx" ON "classification_audit_entries" USING btree ("classification_id","at","seq");--> statement-breakpoint
CREATE INDEX "classifications_workspace_updated_idx" ON "classifications" USING btree ("workspace_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "classifications_workspace_created_idx" ON "classifications" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
CREATE INDEX "classifications_workspace_status_idx" ON "classifications" USING btree ("workspace_id","status");