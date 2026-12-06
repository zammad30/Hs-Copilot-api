import { z } from "zod";
import { BATCH_STATUSES } from "../../common/classification/classification-constants.js";
import type { BatchStatus } from "../../common/classification/classification-constants.js";
import { JURISDICTIONS } from "../../common/jurisdictions/jurisdiction.js";
import { strictObject } from "../../common/pipes/strict-object.js";
import { textSchema } from "../../common/pipes/text-schema.js";
import type { BatchRow } from "./batches.repository.js";

// A header name of the CSV. Mapping keys other than these three (intendedUse and
// origin cannot be mapped) are 422 "Unknown field".
const headerName = textSchema({ max: 200 });

const mappingSchema = strictObject({
  description: headerName,
  sku: headerName.optional(),
  material: headerName.optional(),
});

const MAPPING_MAX = 4096;

// The text fields of the multipart body of POST /batches. `mapping` is JSON text.
// The file is not here: it is a part, not a field, and the service checks it.
export const createBatchSchema = strictObject({
  mapping: z
    .string()
    .max(MAPPING_MAX)
    .transform((text, context) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        context.addIssue({ code: "custom", message: "Must be JSON text" });
        return z.NEVER;
      }
    })
    .pipe(mappingSchema),
  jurisdiction: z.enum(JURISDICTIONS),
});

export type CreateBatchInput = z.infer<typeof createBatchSchema>;

// The Batch of the contract (Types). Strict, so an extra field fails.
export const batchResponseSchema = z.strictObject({
  id: z.string(),
  filename: z.string(),
  total: z.number().int(),
  classified: z.number().int(),
  failed: z.number().int(),
  status: z.enum(BATCH_STATUSES),
  jurisdiction: z.enum(JURISDICTIONS),
  startedAt: z.iso.datetime(),
});

export type BatchResponse = z.infer<typeof batchResponseSchema>;

// complete wins over paused (a complete batch has nothing left to pause), then
// paused, then processing. throttled is never produced before Phase 8.
export function batchStatusOf(
  row: Pick<BatchRow, "total" | "classified" | "failed" | "isPaused">,
): BatchStatus {
  if (row.classified + row.failed >= row.total) {
    return "complete";
  }
  return row.isPaused ? "paused" : "processing";
}

export function toBatchResponse(row: BatchRow): unknown {
  return {
    id: row.id,
    filename: row.filename,
    total: row.total,
    classified: row.classified,
    failed: row.failed,
    status: batchStatusOf(row),
    jurisdiction: row.jurisdiction,
    startedAt: row.startedAt.toISOString(),
  };
}

// Body of POST /batches/:id/bulk-approve: any number from 0 to 100.
export const bulkApproveSchema = strictObject({
  minConfidence: z.number().min(0).max(100),
});

export type BulkApproveInput = z.infer<typeof bulkApproveSchema>;

export const bulkApproveResponseSchema = z.strictObject({
  approved: z.number().int(),
  skipped: z.number().int(),
});

export type BulkApproveResponse = z.infer<typeof bulkApproveResponseSchema>;
