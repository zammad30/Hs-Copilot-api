import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  jsonb,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  ATTRIBUTE_MAX,
  CLASSIFICATION_STATUSES,
  DESCRIPTION_MAX,
  SKU_MAX,
} from "../../common/classification/classification-constants.js";
import { JURISDICTIONS } from "../../common/jurisdictions/jurisdiction.js";
import { isOneOf } from "./check-helpers.js";
import { batches } from "./batches.table.js";
import { workspaces } from "./workspaces.table.js";

// One row per classification. Codes are stored as digits only (contract,
// Conventions) and the API formats them. There is no expires_at: it is computed
// from created_at and the plan's retention when a record is read. Two derived
// facts have no column: "the run is working" is suggested_code = '' (contract,
// Classification while the run works), and the batch columns come with Phase 6.
// The prev_* columns are the one-step undo snapshot, taken before the most
// recent decision and cleared by an undo.
export const classifications = pgTable(
  "classifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    description: text("description").notNull(),
    sku: text("sku"),
    material: text("material"),
    intendedUse: text("intended_use"),
    origin: text("origin"),
    jurisdiction: text("jurisdiction").notNull(),
    suggestedCode: text("suggested_code").notNull().default(""),
    finalCode: text("final_code"),
    overridden: boolean("overridden").notNull().default(false),
    // One decimal, 0 to 100. The repository converts it to a number.
    confidence: numeric("confidence", { precision: 4, scale: 1 }).notNull().default("0"),
    status: text("status").notNull().default("pending"),
    candidates: jsonb("candidates")
      .notNull()
      .default(sql`'[]'::jsonb`),
    evidence: jsonb("evidence")
      .notNull()
      .default(sql`'[]'::jsonb`),
    // The path of the effective code, stored as a snapshot (contract).
    path: jsonb("path"),
    modelVersion: text("model_version"),
    modelIsSample: boolean("model_is_sample"),
    // A display-name copy, like the actor of an audit entry.
    createdBy: text("created_by").notNull(),
    prevStatus: text("prev_status"),
    prevFinalCode: text("prev_final_code"),
    prevOverridden: boolean("prev_overridden"),
    prevPath: jsonb("prev_path"),
    // Set only for a row made by a batch upload. batch_row is the line number as a
    // spreadsheet shows it (the header is row 1, so the first data row is 2).
    batchId: uuid("batch_id"),
    batchRow: integer("batch_row"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "classifications_workspace_id_fkey",
      columns: [table.workspaceId],
      foreignColumns: [workspaces.id],
    }).onDelete("cascade"),
    // Target of the composite foreign keys of audit entries and agent runs, so a
    // child row cannot point at another workspace's classification.
    unique("classifications_workspace_id_id_key").on(table.workspaceId, table.id),
    index("classifications_workspace_updated_idx").on(table.workspaceId, table.updatedAt, table.id),
    index("classifications_workspace_created_idx").on(table.workspaceId, table.createdAt, table.id),
    index("classifications_workspace_status_idx").on(table.workspaceId, table.status),
    // Rows of a batch in file order, and the same row number only once per batch.
    unique("classifications_batch_row_key").on(table.batchId, table.batchRow),
    foreignKey({
      name: "classifications_batch_fkey",
      columns: [table.workspaceId, table.batchId],
      foreignColumns: [batches.workspaceId, batches.id],
    }),
    check(
      "classifications_batch_columns",
      sql`(${table.batchId} is null and ${table.batchRow} is null) or (${table.batchId} is not null and ${table.batchRow} >= 2)`,
    ),
    check(
      "classifications_description_length",
      sql`char_length(${table.description}) between 1 and ${sql.raw(String(DESCRIPTION_MAX))}`,
    ),
    check(
      "classifications_sku_length",
      sql`${table.sku} is null or char_length(${table.sku}) between 1 and ${sql.raw(String(SKU_MAX))}`,
    ),
    check(
      "classifications_attributes_length",
      sql`(${table.material} is null or char_length(${table.material}) between 1 and ${sql.raw(String(ATTRIBUTE_MAX))}) and (${table.intendedUse} is null or char_length(${table.intendedUse}) between 1 and ${sql.raw(String(ATTRIBUTE_MAX))}) and (${table.origin} is null or char_length(${table.origin}) between 1 and ${sql.raw(String(ATTRIBUTE_MAX))})`,
    ),
    check("classifications_jurisdiction_valid", isOneOf(table.jurisdiction, JURISDICTIONS)),
    check("classifications_status_valid", isOneOf(table.status, CLASSIFICATION_STATUSES)),
    check(
      "classifications_suggested_code_format",
      sql`${table.suggestedCode} = '' or ${table.suggestedCode} ~ '^[0-9]{6,12}$'`,
    ),
    check(
      "classifications_final_code_format",
      sql`${table.finalCode} is null or ${table.finalCode} ~ '^[0-9]{6,12}$'`,
    ),
    check(
      "classifications_prev_final_code_format",
      sql`${table.prevFinalCode} is null or ${table.prevFinalCode} ~ '^[0-9]{6,12}$'`,
    ),
    check("classifications_confidence_range", sql`${table.confidence} between 0 and 100`),
    check(
      "classifications_json_shapes",
      sql`jsonb_typeof(${table.candidates}) = 'array' and jsonb_typeof(${table.evidence}) = 'array' and (${table.path} is null or jsonb_typeof(${table.path}) = 'array') and (${table.prevPath} is null or jsonb_typeof(${table.prevPath}) = 'array')`,
    ),
    // The snapshot is all or nothing: a status and the overridden flag go
    // together, and prev_status is valid. The final code and the path may be null.
    check(
      "classifications_undo_snapshot",
      sql`(${table.prevStatus} is null and ${table.prevOverridden} is null and ${table.prevFinalCode} is null and ${table.prevPath} is null) or (${table.prevStatus} is not null and ${table.prevStatus} in ('approved', 'rejected', 'needs_review', 'pending') and ${table.prevOverridden} is not null)`,
    ),
    check(
      "classifications_model_in_step",
      sql`(${table.modelVersion} is null) = (${table.modelIsSample} is null)`,
    ),
  ],
);
