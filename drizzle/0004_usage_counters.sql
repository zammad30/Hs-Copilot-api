CREATE TABLE "usage_counters" (
	"workspace_id" uuid NOT NULL,
	"period_key" text NOT NULL,
	"classifications_used" integer DEFAULT 0 NOT NULL,
	"batch_uploads_used" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_counters_pkey" PRIMARY KEY("workspace_id","period_key"),
	CONSTRAINT "usage_counters_period_key_valid" CHECK ("usage_counters"."period_key" = 'lifetime' or "usage_counters"."period_key" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "usage_counters_classifications_used_valid" CHECK ("usage_counters"."classifications_used" >= 0),
	CONSTRAINT "usage_counters_batch_uploads_used_valid" CHECK ("usage_counters"."batch_uploads_used" >= 0)
);
--> statement-breakpoint
ALTER TABLE "usage_counters" ADD CONSTRAINT "usage_counters_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;