CREATE TABLE "review_rules" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"highlight_above" double precision DEFAULT 90 NOT NULL,
	"require_review_below" double precision DEFAULT 80 NOT NULL,
	"require_clarifying_question" boolean DEFAULT true NOT NULL,
	"require_override_reason" boolean DEFAULT true NOT NULL,
	"second_approver_chapters" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_rules_thresholds_valid" CHECK ("review_rules"."highlight_above" between 0 and 100 and "review_rules"."require_review_below" between 0 and 100 and "review_rules"."require_review_below" <= "review_rules"."highlight_above"),
	CONSTRAINT "review_rules_chapters_valid" CHECK ("review_rules"."second_approver_chapters" <@ ARRAY['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '25', '26', '27', '28', '29', '30', '31', '32', '33', '34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46', '47', '48', '49', '50', '51', '52', '53', '54', '55', '56', '57', '58', '59', '60', '61', '62', '63', '64', '65', '66', '67', '68', '69', '70', '71', '72', '73', '74', '75', '76', '77', '78', '79', '80', '81', '82', '83', '84', '85', '86', '87', '88', '89', '90', '91', '92', '93', '94', '95', '96', '97']::text[])
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "sessions_token_hash_format" CHECK ("sessions"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "sessions_expiry_after_creation" CHECK ("sessions"."expires_at" > "sessions"."created_at")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_key" UNIQUE("email"),
	CONSTRAINT "users_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "users_email_format" CHECK ("users"."email" = lower(btrim("users"."email")) and char_length("users"."email") between 1 and 254),
	CONSTRAINT "users_name_length" CHECK (char_length(btrim("users"."name")) between 1 and 100),
	CONSTRAINT "users_password_hash_not_empty" CHECK (char_length("users"."password_hash") > 0)
);
--> statement-breakpoint
ALTER TABLE "review_rules" ADD CONSTRAINT "review_rules_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_fkey" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."users"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_member_fkey" FOREIGN KEY ("workspace_id","id","email") REFERENCES "public"."members"("workspace_id","id","email") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sessions_workspace_id_user_id_idx" ON "sessions" USING btree ("workspace_id","user_id");