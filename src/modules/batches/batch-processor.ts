import { Injectable, Logger } from "@nestjs/common";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { Clock } from "../../common/time/clock.js";
import { TransactionRunner } from "../../database/transaction-runner.js";
import { ClassificationEngine } from "../agent-runs/classification-engine.js";
import { ClassificationBatchRowsService } from "../classifications/classification-batch-rows.service.js";
import { BatchRepository } from "./batches.repository.js";

// Rows per transaction, and the most chunks one call runs (500 rows at most). A
// call that stops at the limit is continued by the next poll.
export const BATCH_CHUNK_SIZE = 25;
export const BATCH_MAX_CHUNKS = 25;

// Runs the pending rows of a batch (contract, Batches and CSV) without a queue
// (docs/decisions.md, decisions 4 and 5): work is started after the response of an
// upload, a resume or a poll, and the state lives only in the database, so a
// restart loses nothing and the next poll continues. One chunk is one short
// transaction: it takes the batch row FOR UPDATE SKIP LOCKED (so two callers never
// work on one batch, and the second simply leaves), stops when the batch is paused or
// done, claims up to BATCH_CHUNK_SIZE pending rows with SKIP LOCKED (it never waits
// for a row that a decision or a delete holds), completes them with the engine and
// adds them to \`classified\`. The engine runs inside the transaction because the
// stub is instant (docs/decisions.md, Phase 5, answer 2). Phase 8 moves the slow
// call out of it. Lock order: the batch row, then rows with SKIP LOCKED, and the
// delete route takes a row and then the batch row, which cannot deadlock because the
// processor never waits for a row.
@Injectable()
export class BatchProcessor {
  private readonly logger = new Logger(BatchProcessor.name);
  private readonly running = new Set<string>();

  constructor(
    private readonly repository: BatchRepository,
    private readonly runner: TransactionRunner,
    private readonly clock: Clock,
    private readonly engine: ClassificationEngine,
    private readonly rows: ClassificationBatchRowsService,
  ) {}

  // Runs chunks until there is nothing left to do, the batch is paused, another
  // caller works on it or the chunk limit is reached. Never rejects: a failure is
  // logged by code only and the next poll tries again.
  async run(workspaceId: WorkspaceId, batchId: string): Promise<void> {
    const key = `${workspaceId}:${batchId}`;
    if (this.running.has(key)) {
      return;
    }
    this.running.add(key);
    try {
      for (let chunk = 0; chunk < BATCH_MAX_CHUNKS; chunk += 1) {
        if ((await this.processChunk(workspaceId, batchId)) === 0) {
          return;
        }
      }
    } catch (error) {
      this.logger.warn(`Batch processing failed (code ${readDatabaseErrorCode(error) ?? "none"})`);
    } finally {
      this.running.delete(key);
    }
  }

  // One chunk. Returns the number of rows completed, 0 when there was nothing to do.
  async processChunk(workspaceId: WorkspaceId, batchId: string): Promise<number> {
    const now = this.clock.now();
    return this.runner.run(async (tx) => {
      const batch = await this.repository.lock(workspaceId, batchId, { skipLocked: true }, tx);
      if (batch === undefined || batch.isPaused || batch.classified + batch.failed >= batch.total) {
        return 0;
      }
      const pending = await this.rows.claimPending(workspaceId, batchId, BATCH_CHUNK_SIZE, now, tx);
      for (const row of pending) {
        const result = await this.engine.classify({
          description: row.description,
          attributes: row.material === null ? {} : { material: row.material },
          jurisdiction: row.jurisdiction,
        });
        await this.rows.complete(workspaceId, row, result, now, tx);
      }
      if (pending.length > 0) {
        await this.repository.addClassified(workspaceId, batchId, pending.length, now, tx);
      }
      return pending.length;
    });
  }
}
