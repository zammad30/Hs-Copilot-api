import { sql } from "drizzle-orm";
import { check, foreignKey, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { members } from "./members.table.js";
import { workspaces } from "./workspaces.table.js";

// One row per person who can sign in. The id is the member id (contract
// version 3), and the composite foreign key to members keeps workspace and
// email in step with the member row. Email is unique across all workspaces
// because sign-in takes only an email and a password.
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    // Opaque text. The hashing algorithm is decided in Phase 3.
    passwordHash: text("password_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "users_workspace_id_fkey",
      columns: [table.workspaceId],
      foreignColumns: [workspaces.id],
    }).onDelete("cascade"),
    // No cascade: a member row cannot be deleted while its user row exists.
    // The service deletes the user first, then the member.
    foreignKey({
      name: "users_member_fkey",
      columns: [table.workspaceId, table.id, table.email],
      foreignColumns: [members.workspaceId, members.id, members.email],
    }),
    unique("users_email_key").on(table.email),
    // Target for the composite foreign key of sessions.
    unique("users_workspace_id_id_key").on(table.workspaceId, table.id),
    check(
      "users_email_format",
      sql`${table.email} = lower(btrim(${table.email})) and char_length(${table.email}) between 1 and 254`,
    ),
    check("users_name_length", sql`char_length(btrim(${table.name})) between 1 and 100`),
    check("users_password_hash_not_empty", sql`char_length(${table.passwordHash}) > 0`),
  ],
);
