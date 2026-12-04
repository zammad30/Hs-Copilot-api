import { sql } from "drizzle-orm";
import { check, foreignKey, integer, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.table.js";

// One row per workspace and period. The period key is "lifetime" or a UTC month
// as "YYYY-MM". Every creation will count in both rows, and the plan decides
// which row is read (docs/decisions.md, 2026-12-04). A missing row means 0, so
// nothing creates these rows before the first creation. No trigger stops a
// decrease: the code never decrements, and CHECK >= 0 keeps the numbers valid.
export const usageCounters = pgTable(
  "usage_counters",
  {
    workspaceId: uuid("workspace_id").notNull(),
    periodKey: text("period_key").notNull(),
    classificationsUsed: integer("classifications_used").notNull().default(0),
    batchUploadsUsed: integer("batch_uploads_used").notNull().default(0),
  },
  (table) => [
    primaryKey({ name: "usage_counters_pkey", columns: [table.workspaceId, table.periodKey] }),
    foreignKey({
      name: "usage_counters_workspace_id_fkey",
      columns: [table.workspaceId],
      foreignColumns: [workspaces.id],
    }).onDelete("cascade"),
    check(
      "usage_counters_period_key_valid",
      sql`${table.periodKey} = 'lifetime' or ${table.periodKey} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`,
    ),
    check("usage_counters_classifications_used_valid", sql`${table.classificationsUsed} >= 0`),
    check("usage_counters_batch_uploads_used_valid", sql`${table.batchUploadsUsed} >= 0`),
  ],
);
