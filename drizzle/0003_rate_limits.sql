CREATE TABLE "rate_limits" (
	"key_hash" text PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "rate_limits_key_hash_format" CHECK ("rate_limits"."key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "rate_limits_count_positive" CHECK ("rate_limits"."count" >= 1)
);
--> statement-breakpoint
CREATE INDEX "rate_limits_window_start_idx" ON "rate_limits" USING btree ("window_start");