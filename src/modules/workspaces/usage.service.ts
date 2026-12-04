import { Injectable } from "@nestjs/common";
import { AppError, PlanLimitReachedError } from "../../common/errors/app-error.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { findPlanId } from "../../common/plans/plan-id.js";
import type { Transaction } from "../../database/transaction.js";
import { PlanCatalog } from "../plans/plan-catalog.js";
import { LIFETIME_PERIOD_KEY, periodKeyFor } from "./usage-period.js";
import { UsageRepository } from "./usage.repository.js";
import { WorkspaceRepository } from "./workspaces.repository.js";

export interface BatchLimits {
  readonly uploadsPerMonth: number;
  readonly maxRows: number;
}

// The write side of usage (the read side is part of GET /workspace).
@Injectable()
export class UsageService {
  constructor(
    private readonly workspaces: WorkspaceRepository,
    private readonly usage: UsageRepository,
    private readonly plans: PlanCatalog,
  ) {}

  // Counts `amount` new classifications against the plan, inside the caller's
  // creation transaction, so a refusal rolls the whole creation back and a
  // success stands or falls with the record (contract, Limit errors).
  //
  // Every creation counts in both rows, the "lifetime" row and the row of the
  // current UTC month, and the plan decides which one is judged (docs/decisions.md,
  // 2026-12-04). The rows are always written in the same order, lifetime first,
  // whatever the plan, so two requests never take the two row locks in opposite
  // orders (a plan switch by hand in the middle could otherwise make them). The
  // plan is read without a lock: it is the plan at the start of the request. The
  // judged row is one atomic conditional upsert, which locks the row, so the
  // limit holds under concurrency. A refusal is 403 plan_limit_reached with the
  // reason, the limit and the current count of that period.
  async consumeClassifications(
    workspaceId: WorkspaceId,
    amount: number,
    now: Date,
    tx: Transaction,
  ): Promise<void> {
    if (!Number.isInteger(amount) || amount < 1) {
      throw new RangeError("Usage can only grow by a positive whole number");
    }
    const row = await this.workspaces.findById(workspaceId, tx);
    if (row === undefined) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    const planId = findPlanId(row.plan);
    if (planId === undefined) {
      // The column has a CHECK, so this is a bug, not a client problem.
      throw new Error("Unknown plan in the database");
    }
    const { limit, period } = this.plans.get(planId).limits.classifications;
    const judgedKey = periodKeyFor(period, now);

    for (const key of [LIFETIME_PERIOD_KEY, periodKeyFor("month", now)]) {
      if (key !== judgedKey) {
        await this.usage.addClassifications(workspaceId, key, amount, tx);
        continue;
      }
      const used =
        amount > limit
          ? undefined
          : await this.usage.addClassificationsWithin(workspaceId, key, amount, limit, tx);
      if (used === undefined) {
        const current = await this.usage.read(workspaceId, key, tx);
        throw new PlanLimitReachedError("classifications", limit, current.classificationsUsed);
      }
    }
  }

  // The checks of POST /batches that come before the file is parsed (contract,
  // Batches and CSV: feature, then batch_uploads). A plain read of the plan and of
  // this month's upload count, so it is only a first answer: consumeBatch judges
  // again, atomically, in the creation transaction. Returns the plan's limits for
  // the checks that follow (maxRows).
  async assertBatchUploadAllowed(workspaceId: WorkspaceId, now: Date): Promise<BatchLimits> {
    const { batch } = await this.readBatchPlan(workspaceId);
    if (batch.uploadsPerMonth === 0 && batch.maxRows === 0) {
      throw new PlanLimitReachedError("feature", 0, 0);
    }
    const current = await this.usage.read(workspaceId, periodKeyFor("month", now));
    if (current.batchUploadsUsed >= batch.uploadsPerMonth) {
      throw new PlanLimitReachedError(
        "batch_uploads",
        batch.uploadsPerMonth,
        current.batchUploadsUsed,
      );
    }
    return batch;
  }

  // Counts one batch upload of `rows` rows, inside the creation transaction of the
  // batch. Both counters grow in the lifetime row and in the row of the current
  // UTC month, lifetime first (the order of consumeClassifications, so the two
  // never take the row locks in opposite orders). The upload limit is judged on
  // the month row. The classification limit is judged on the row of the plan's
  // classification period. A refusal throws and rolls the creation back. When both
  // limits would be passed, batch_uploads wins (contract order).
  async consumeBatch(
    workspaceId: WorkspaceId,
    rows: number,
    now: Date,
    tx: Transaction,
  ): Promise<void> {
    if (!Number.isInteger(rows) || rows < 1) {
      throw new RangeError("A batch needs a positive whole number of rows");
    }
    const { batch, classifications } = await this.readBatchPlan(workspaceId, tx);
    if (batch.uploadsPerMonth === 0 && batch.maxRows === 0) {
      throw new PlanLimitReachedError("feature", 0, 0);
    }
    const monthKey = periodKeyFor("month", now);
    const classificationKey = periodKeyFor(classifications.period, now);

    for (const key of [LIFETIME_PERIOD_KEY, monthKey]) {
      const judgesUploads = key === monthKey;
      const judgesClassifications = key === classificationKey;
      const limits = {
        ...(judgesClassifications ? { classifications: classifications.limit } : {}),
        ...(judgesUploads ? { uploads: batch.uploadsPerMonth } : {}),
      };
      const isOverUploads = judgesUploads && batch.uploadsPerMonth < 1;
      const isOverClassifications = judgesClassifications && rows > classifications.limit;
      const isAdded =
        isOverUploads || isOverClassifications
          ? false
          : await this.usage.addBatch(workspaceId, key, rows, limits, tx);
      if (!isAdded) {
        const current = await this.usage.read(workspaceId, key, tx);
        if (judgesUploads && current.batchUploadsUsed + 1 > batch.uploadsPerMonth) {
          throw new PlanLimitReachedError(
            "batch_uploads",
            batch.uploadsPerMonth,
            current.batchUploadsUsed,
          );
        }
        throw new PlanLimitReachedError(
          "classifications",
          classifications.limit,
          current.classificationsUsed,
        );
      }
    }
  }

  private async readBatchPlan(workspaceId: WorkspaceId, tx?: Transaction) {
    const row = await this.workspaces.findById(workspaceId, tx);
    if (row === undefined) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    const planId = findPlanId(row.plan);
    if (planId === undefined) {
      // The column has a CHECK, so this is a bug, not a client problem.
      throw new Error("Unknown plan in the database");
    }
    const limits = this.plans.get(planId).limits;
    return { batch: limits.batch, classifications: limits.classifications };
  }
}
