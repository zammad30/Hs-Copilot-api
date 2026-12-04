import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  BATCH_FILENAME_MAX,
  BATCH_MAX_ROWS,
} from "../../common/classification/classification-constants.js";
import { JURISDICTIONS } from "../../common/jurisdictions/jurisdiction.js";
import { isOneOf } from "./check-helpers.js";
import { workspaces } from "./workspaces.table.js";

// One row per uploaded CSV (contract, Batches and CSV). The counters are stored,
// not counted from the rows, because they never go down when a row is deleted.
// `failed` counts rows whose run failed and rows that were deleted or expired while
// still pending (docs/decisions.md, 2026-12-05), so a batch can still complete. The
// status is derived: paused by the flag, complete when classified + failed = total,
// otherwise processing. A batch is deleted by the cleanup once no classification
// points at it (the foreign key from classifications has no cascade).
export const batches = pgTable(
  "batches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    filename: text("filename").notNull(),
    jurisdiction: text("jurisdiction").notNull(),
    total: integer("total").notNull(),
    classified: integer("classified").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    isPaused: boolean("is_paused").notNull().default(false),
    // A display-name copy, like classifications.created_by.
    createdBy: text("created_by").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "batches_workspace_id_fkey",
      columns: [table.workspaceId],
      foreignColumns: [workspaces.id],
    }).onDelete("cascade"),
    // Target of the composite foreign key of classifications.
    unique("batches_workspace_id_id_key").on(table.workspaceId, table.id),
    index("batches_workspace_started_idx").on(table.workspaceId, table.startedAt),
    check("batches_jurisdiction_valid", isOneOf(table.jurisdiction, JURISDICTIONS)),
    check(
      "batches_filename_length",
      sql`char_length(${table.filename}) between 1 and ${sql.raw(String(BATCH_FILENAME_MAX))}`,
    ),
    check(
      "batches_total_valid",
      sql`${table.total} between 1 and ${sql.raw(String(BATCH_MAX_ROWS))}`,
    ),
    check(
      "batches_counters_valid",
      sql`${table.classified} >= 0 and ${table.failed} >= 0 and ${table.classified} + ${table.failed} <= ${table.total}`,
    ),
  ],
);
