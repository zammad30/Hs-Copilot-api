CREATE TABLE "batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"filename" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"total" integer NOT NULL,
	"classified" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"is_paused" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "batches_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "batches_jurisdiction_valid" CHECK ("batches"."jurisdiction" in ('US_HTS', 'EU_CN', 'UK_UKGT', 'CA_CCT', 'AU_WT', 'TR_GTIP')),
	CONSTRAINT "batches_filename_length" CHECK (char_length("batches"."filename") between 1 and 255),
	CONSTRAINT "batches_total_valid" CHECK ("batches"."total" between 1 and 500),
	CONSTRAINT "batches_counters_valid" CHECK ("batches"."classified" >= 0 and "batches"."failed" >= 0 and "batches"."classified" + "batches"."failed" <= "batches"."total")
);
--> statement-breakpoint
ALTER TABLE "classifications" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "classifications" ADD COLUMN "batch_row" integer;--> statement-breakpoint
ALTER TABLE "batches" ADD CONSTRAINT "batches_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "batches_workspace_started_idx" ON "batches" USING btree ("workspace_id","started_at");--> statement-breakpoint
ALTER TABLE "classifications" ADD CONSTRAINT "classifications_batch_fkey" FOREIGN KEY ("workspace_id","batch_id") REFERENCES "public"."batches"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "classifications" ADD CONSTRAINT "classifications_batch_row_key" UNIQUE("batch_id","batch_row");--> statement-breakpoint
ALTER TABLE "classifications" ADD CONSTRAINT "classifications_batch_columns" CHECK (("classifications"."batch_id" is null and "classifications"."batch_row" is null) or ("classifications"."batch_id" is not null and "classifications"."batch_row" >= 2));