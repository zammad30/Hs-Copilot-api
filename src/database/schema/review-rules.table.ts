import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  foreignKey,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.table.js";

// Chapters "01" to "97", the only values allowed in secondApproverChapters.
const CHAPTERS = Array.from({ length: 97 }, (_, index) => String(index + 1).padStart(2, "0"));
const CHAPTER_LIST = sql.raw(CHAPTERS.map((chapter) => `'${chapter}'`).join(", "));

// One row per workspace, so the workspace id is the primary key. Uniqueness of
// the chapter list is checked by the service, a CHECK cannot compare elements.
export const reviewRules = pgTable(
  "review_rules",
  {
    workspaceId: uuid("workspace_id").primaryKey(),
    highlightAbove: doublePrecision("highlight_above").notNull().default(90),
    requireReviewBelow: doublePrecision("require_review_below").notNull().default(80),
    requireClarifyingQuestion: boolean("require_clarifying_question").notNull().default(true),
    requireOverrideReason: boolean("require_override_reason").notNull().default(true),
    secondApproverChapters: text("second_approver_chapters")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "review_rules_workspace_id_fkey",
      columns: [table.workspaceId],
      foreignColumns: [workspaces.id],
    }).onDelete("cascade"),
    check(
      "review_rules_thresholds_valid",
      sql`${table.highlightAbove} between 0 and 100 and ${table.requireReviewBelow} between 0 and 100 and ${table.requireReviewBelow} <= ${table.highlightAbove}`,
    ),
    check(
      "review_rules_chapters_valid",
      sql`${table.secondApproverChapters} <@ ARRAY[${CHAPTER_LIST}]::text[]`,
    ),
  ],
);
