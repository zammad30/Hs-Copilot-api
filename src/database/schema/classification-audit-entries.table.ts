import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { AUDIT_ACTIONS } from "../../common/classification/classification-constants.js";
import { isOneOf } from "./check-helpers.js";
import { classifications } from "./classifications.table.js";

// The audit trail of one classification, oldest first. The composite foreign
// key keeps the workspace in step with the classification, and the cascade is
// the hard delete of the contract ("the audit trail goes with it"). `seq` makes
// the order stable when two entries have the same instant. Entries are never
// updated.
export const classificationAuditEntries = pgTable(
  "classification_audit_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    classificationId: uuid("classification_id").notNull(),
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity().notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    // The display name at the time, or "AI agent" (contract, Decision rules).
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    detail: text("detail").notNull(),
  },
  (table) => [
    foreignKey({
      name: "classification_audit_entries_classification_fkey",
      columns: [table.workspaceId, table.classificationId],
      foreignColumns: [classifications.workspaceId, classifications.id],
    }).onDelete("cascade"),
    index("classification_audit_entries_order_idx").on(table.classificationId, table.at, table.seq),
    check("classification_audit_entries_action_valid", isOneOf(table.action, AUDIT_ACTIONS)),
    check(
      "classification_audit_entries_actor_length",
      sql`char_length(${table.actor}) between 1 and 200`,
    ),
  ],
);
