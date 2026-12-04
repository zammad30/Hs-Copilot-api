import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { classifications } from "./classifications.table.js";

// The state of one agent run (contract, Agent runs). Run state lives in the
// database, never in memory (docs/architecture.md, section 8). Phase 5 stores
// completed stub runs only. The composite foreign key keeps the run in the
// workspace of its classification and goes with it when that is deleted.
export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    classificationId: uuid("classification_id").notNull(),
    steps: jsonb("steps").notNull(),
    question: jsonb("question"),
    error: jsonb("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "agent_runs_classification_fkey",
      columns: [table.workspaceId, table.classificationId],
      foreignColumns: [classifications.workspaceId, classifications.id],
    }).onDelete("cascade"),
    unique("agent_runs_workspace_id_id_key").on(table.workspaceId, table.id),
    index("agent_runs_classification_idx").on(table.classificationId),
    check("agent_runs_steps_shape", sql`jsonb_typeof(${table.steps}) = 'array'`),
    check(
      "agent_runs_question_error_shape",
      sql`(${table.question} is null or jsonb_typeof(${table.question}) = 'object') and (${table.error} is null or jsonb_typeof(${table.error}) = 'object')`,
    ),
  ],
);
