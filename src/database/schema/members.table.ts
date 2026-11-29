import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { isOneOf } from "./check-helpers.js";
import { workspaces } from "./workspaces.table.js";

export const MEMBER_ROLES = ["admin", "reviewer", "analyst"] as const;
export const MEMBER_STATUSES = ["active", "invited"] as const;

// Members and invites share one table. An invited member has a token hash and
// an expiry. An expired invite stays "invited": expiry needs the clock, so the
// repository decides it (and the seat count) in Phase 3.
export const members = pgTable(
  "members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    email: text("email").notNull(),
    role: text("role").notNull(),
    status: text("status").notNull(),
    inviteTokenHash: text("invite_token_hash"),
    inviteExpiresAt: timestamp("invite_expires_at", { withTimezone: true }),
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "members_workspace_id_fkey",
      columns: [table.workspaceId],
      foreignColumns: [workspaces.id],
    }).onDelete("cascade"),
    // Targets for composite foreign keys (users, sessions), so a row cannot
    // point at a member of another workspace.
    unique("members_workspace_id_id_key").on(table.workspaceId, table.id),
    unique("members_workspace_id_id_email_key").on(table.workspaceId, table.id, table.email),
    unique("members_workspace_id_email_key").on(table.workspaceId, table.email),
    uniqueIndex("members_invite_token_hash_key")
      .on(table.inviteTokenHash)
      .where(sql`${table.inviteTokenHash} is not null`),
    check(
      "members_email_format",
      sql`${table.email} = lower(btrim(${table.email})) and char_length(${table.email}) between 1 and 254`,
    ),
    check("members_role_valid", isOneOf(table.role, MEMBER_ROLES)),
    check("members_status_valid", isOneOf(table.status, MEMBER_STATUSES)),
    check(
      "members_invite_token_hash_format",
      sql`${table.inviteTokenHash} is null or ${table.inviteTokenHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "members_invite_state",
      sql`(${table.status} = 'invited' and ${table.inviteTokenHash} is not null and ${table.inviteExpiresAt} is not null and ${table.lastActiveAt} is null) or (${table.status} = 'active' and ${table.inviteTokenHash} is null and ${table.inviteExpiresAt} is null)`,
    ),
  ],
);
