import { Injectable } from "@nestjs/common";
import { AppError, PlanLimitReachedError } from "../../common/errors/app-error.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { findPlanId } from "../../common/plans/plan-id.js";
import type { Transaction } from "../../database/transaction.js";
import { PlanCatalog } from "../plans/plan-catalog.js";
import { LIFETIME_PERIOD_KEY, periodKeyFor } from "./usage-period.js";
import { UsageRepository } from "./usage.repository.js";
import { WorkspaceRepository } from "./workspaces.repository.js";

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
}
