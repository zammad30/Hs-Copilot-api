CREATE TABLE "members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"status" text NOT NULL,
	"invite_token_hash" text,
	"invite_expires_at" timestamp with time zone,
	"last_active_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "members_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "members_workspace_id_id_email_key" UNIQUE("workspace_id","id","email"),
	CONSTRAINT "members_workspace_id_email_key" UNIQUE("workspace_id","email"),
	CONSTRAINT "members_email_format" CHECK ("members"."email" = lower(btrim("members"."email")) and char_length("members"."email") between 1 and 254),
	CONSTRAINT "members_role_valid" CHECK ("members"."role" in ('admin', 'reviewer', 'analyst')),
	CONSTRAINT "members_status_valid" CHECK ("members"."status" in ('active', 'invited')),
	CONSTRAINT "members_invite_token_hash_format" CHECK ("members"."invite_token_hash" is null or "members"."invite_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "members_invite_state" CHECK (("members"."status" = 'invited' and "members"."invite_token_hash" is not null and "members"."invite_expires_at" is not null and "members"."last_active_at" is null) or ("members"."status" = 'active' and "members"."invite_token_hash" is null and "members"."invite_expires_at" is null))
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"default_jurisdiction" text DEFAULT 'US_HTS' NOT NULL,
	"plan" text DEFAULT 'free' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspaces_name_length" CHECK (char_length("workspaces"."name") between 1 and 80),
	CONSTRAINT "workspaces_default_jurisdiction_valid" CHECK ("workspaces"."default_jurisdiction" in ('US_HTS', 'EU_CN', 'UK_UKGT', 'CA_CCT', 'AU_WT', 'TR_GTIP')),
	CONSTRAINT "workspaces_plan_valid" CHECK ("workspaces"."plan" in ('free', 'solo', 'team'))
);
--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "members_invite_token_hash_key" ON "members" USING btree ("invite_token_hash") WHERE "members"."invite_token_hash" is not null;