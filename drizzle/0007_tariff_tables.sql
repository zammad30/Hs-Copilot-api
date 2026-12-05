CREATE TABLE "tariff_editions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"jurisdiction" text NOT NULL,
	"source" text NOT NULL,
	"edition_label" text NOT NULL,
	"checksum" text NOT NULL,
	"line_count" integer NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"is_current" boolean DEFAULT false NOT NULL,
	CONSTRAINT "tariff_editions_jurisdiction_checksum_key" UNIQUE("jurisdiction","checksum"),
	CONSTRAINT "tariff_editions_jurisdiction_valid" CHECK ("tariff_editions"."jurisdiction" in ('US_HTS', 'EU_CN', 'UK_UKGT', 'CA_CCT', 'AU_WT', 'TR_GTIP')),
	CONSTRAINT "tariff_editions_checksum_format" CHECK ("tariff_editions"."checksum" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "tariff_editions_line_count_valid" CHECK ("tariff_editions"."line_count" > 0),
	CONSTRAINT "tariff_editions_label_length" CHECK (char_length("tariff_editions"."edition_label") between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "tariff_lines" (
	"edition_id" uuid NOT NULL,
	"code" text NOT NULL,
	"title" text NOT NULL,
	"full_title" text NOT NULL,
	"ancestors" text[] NOT NULL,
	"is_leaf" boolean NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "tariff_lines_pkey" PRIMARY KEY("edition_id","code"),
	CONSTRAINT "tariff_lines_code_format" CHECK ("tariff_lines"."code" ~ '^[0-9]{2}([0-9]{2}){0,4}$')
);
--> statement-breakpoint
ALTER TABLE "tariff_lines" ADD CONSTRAINT "tariff_lines_edition_id_fkey" FOREIGN KEY ("edition_id") REFERENCES "public"."tariff_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tariff_editions_one_current_idx" ON "tariff_editions" USING btree ("jurisdiction") WHERE "tariff_editions"."is_current";