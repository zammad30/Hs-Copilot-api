import { Injectable, Logger } from "@nestjs/common";
import {
  AppError,
  PlanLimitReachedError,
  ValidationFailedError,
} from "../../common/errors/app-error.js";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { isUuidV4 } from "../../common/ids/uuid.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { Clock } from "../../common/time/clock.js";
import { TransactionRunner } from "../../database/transaction-runner.js";
import { ClassificationBatchRowsService } from "../classifications/classification-batch-rows.service.js";
import { ClassificationsCollectionService } from "../classifications/classifications-collection.service.js";
import type { ClassificationListResponse } from "../classifications/classifications-collection.service.js";
import type { ListClassificationsQuery } from "../classifications/classifications-collection.schemas.js";
import { UsageService } from "../workspaces/usage.service.js";
import { readBatchCsv } from "./batch-csv.js";
import { sanitizeFilename } from "./batch-upload.js";
import type { UploadedCsvFile } from "./batch-upload.js";
import { BatchRepository } from "./batches.repository.js";
import type { BatchRow } from "./batches.repository.js";
import {
  batchResponseSchema,
  batchStatusOf,
  bulkApproveResponseSchema,
  toBatchResponse,
} from "./batches.schemas.js";
import type { BatchResponse, BulkApproveResponse, CreateBatchInput } from "./batches.schemas.js";

// A malformed id is the same 404 as an unknown one (checked here and not in a pipe,
// so the 422 of the body comes first, like everywhere).
export function requireWellFormedBatchId(id: string): void {
  if (!isUuidV4(id)) {
    throw new AppError(404, "not_found", "Resource not found");
  }
}

// The cleanup of empty batches runs at most this often per process and removes at
// most this many (the same shape as the other cleanups).
export const BATCH_CLEANUP_INTERVAL_MS = 60_000;
export const BATCH_CLEANUP_SIZE = 100;

// A response body, and whether the caller should start the processor after the
// response (the batch has work left and is not paused).
export interface BatchOutcome<T> {
  readonly body: T;
  readonly shouldProcess: boolean;
}

@Injectable()
export class BatchesService {
  private readonly logger = new Logger(BatchesService.name);
  private lastCleanupAt: number | undefined;

  constructor(
    private readonly repository: BatchRepository,
    private readonly runner: TransactionRunner,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly usage: UsageService,
    private readonly rows: ClassificationBatchRowsService,
    private readonly collection: ClassificationsCollectionService,
  ) {}

  // POST /batches. The field 422s came from the pipe. The order from here is the
  // contract's: a missing file (422), plan feature, batch_uploads, the parse (422
  // invalid_csv), batch_rows, then, inside the one creation transaction, the
  // classifications limit. The batch, its rows, their runs and the usage are one
  // transaction with the usage last, so a refusal leaves nothing behind. No row is
  // processed here: the processor does that after the response.
  async create(
    user: AuthenticatedUser,
    file: UploadedCsvFile | undefined,
    input: CreateBatchInput,
  ): Promise<BatchOutcome<BatchResponse>> {
    if (file === undefined) {
      throw new ValidationFailedError([{ path: "file", message: "File is required" }]);
    }
    const now = this.clock.now();
    const workspaceId = user.workspaceId;
    const limits = await this.usage.assertBatchUploadAllowed(workspaceId, now);

    const result = readBatchCsv(file.buffer, input.mapping);
    if (result.kind === "invalid") {
      throw new AppError(422, "invalid_csv", "The CSV file cannot be used", {
        issues: result.issues,
      });
    }
    const rowCount = result.kind === "too_many_rows" ? result.rowCount : result.rows.length;
    if (result.kind === "too_many_rows" || rowCount > limits.maxRows) {
      throw new PlanLimitReachedError("batch_rows", limits.maxRows, rowCount);
    }

    const batch = {
      id: this.ids.newId(),
      filename: sanitizeFilename(file.originalname),
      jurisdiction: input.jurisdiction,
      total: rowCount,
      createdBy: user.name,
      now,
    };
    await this.runner.run(async (tx) => {
      await this.repository.insert(workspaceId, batch, tx);
      await this.rows.createPending(user, batch, result.rows, now, tx);
      await this.usage.consumeBatch(workspaceId, rowCount, now, tx);
    });

    return {
      body: batchResponseSchema.parse(
        toBatchResponse({
          id: batch.id,
          filename: batch.filename,
          jurisdiction: batch.jurisdiction,
          total: batch.total,
          classified: 0,
          failed: 0,
          isPaused: false,
          startedAt: now,
        }),
      ),
      shouldProcess: true,
    };
  }

  // The batch of the session's workspace, or the 404 of every missing record.
  async find(user: AuthenticatedUser, id: string): Promise<BatchRow> {
    requireWellFormedBatchId(id);
    const row = await this.repository.findById(user.workspaceId, id);
    if (row === undefined) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    return row;
  }

  // A poll also resumes unfinished work (after a restart, say), so the caller
  // starts the processor after the response when the batch is still processing.
  async get(user: AuthenticatedUser, id: string): Promise<BatchOutcome<BatchResponse>> {
    const row = await this.find(user, id);
    return {
      body: batchResponseSchema.parse(toBatchResponse(row)),
      shouldProcess: batchStatusOf(row) === "processing",
    };
  }

  // GET /batches/:id/items: the list of classifications with the batch filter. The
  // batch is looked up first, so an unknown batch is 404 and not an empty list.
  async items(
    user: AuthenticatedUser,
    id: string,
    query: ListClassificationsQuery,
  ): Promise<BatchOutcome<ClassificationListResponse>> {
    const row = await this.find(user, id);
    return {
      body: await this.collection.list(user, query, id),
      shouldProcess: batchStatusOf(row) === "processing",
    };
  }

  // POST /batches/:id/pause and /resume. The batch row is locked, so the request
  // waits for a running chunk (a few rows at most) and then judges the batch as it
  // is. A complete batch is 409 invalid_state, a batch already in the asked state is
  // a 200 with nothing written.
  async setPaused(
    user: AuthenticatedUser,
    id: string,
    isPaused: boolean,
  ): Promise<BatchOutcome<BatchResponse>> {
    requireWellFormedBatchId(id);
    const now = this.clock.now();
    const row = await this.runner.run(async (tx) => {
      const locked = await this.repository.lock(user.workspaceId, id, { skipLocked: false }, tx);
      if (locked === undefined) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      if (batchStatusOf(locked) === "complete") {
        throw new AppError(409, "invalid_state", "The batch is already complete");
      }
      if (locked.isPaused === isPaused) {
        return locked;
      }
      await this.repository.setPaused(user.workspaceId, id, isPaused, now, tx);
      return { ...locked, isPaused };
    });
    return {
      body: batchResponseSchema.parse(toBatchResponse(row)),
      shouldProcess: batchStatusOf(row) === "processing",
    };
  }

  // POST /batches/:id/bulk-approve (reviewer and admin, checked by the controller).
  // 404 for a missing batch, then one transaction approves the eligible rows.
  async bulkApprove(
    user: AuthenticatedUser,
    id: string,
    minConfidence: number,
  ): Promise<BulkApproveResponse> {
    await this.find(user, id);
    const now = this.clock.now();
    const result = await this.runner.run((tx) =>
      this.rows.approveBatchRows(user, id, minConfidence, now, tx),
    );
    return bulkApproveResponseSchema.parse(result);
  }

  // The cleanup of empty batches after a write request, at most once a minute per
  // process. A batch is empty when every row was deleted or expired and removed. A
  // failure is logged by code only and never reaches the caller.
  async cleanupEmptyIfDue(workspaceId: WorkspaceId): Promise<void> {
    const now = this.clock.now().getTime();
    if (this.lastCleanupAt !== undefined && now - this.lastCleanupAt < BATCH_CLEANUP_INTERVAL_MS) {
      return;
    }
    this.lastCleanupAt = now;
    try {
      await this.repository.deleteEmpty(workspaceId, BATCH_CLEANUP_SIZE);
    } catch (error) {
      this.logger.warn(
        `Empty batch cleanup failed (code ${readDatabaseErrorCode(error) ?? "none"})`,
      );
    }
  }
}
