import { Inject, Injectable } from "@nestjs/common";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { reviewRules } from "../../database/schema/review-rules.table.js";
import { executorOf } from "../../database/transaction.js";
import type { Transaction } from "../../database/transaction.js";

export interface ReviewRulesValues {
  readonly highlightAbove: number;
  readonly requireReviewBelow: number;
  readonly requireClarifyingQuestion: boolean;
  readonly requireOverrideReason: boolean;
  readonly secondApproverChapters: readonly string[];
}

// Owner of the review_rules table. Only what sign-up needs for now.
@Injectable()
export class ReviewRulesRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  // The workspace id is the primary key: one row per workspace.
  async insert(
    workspaceId: WorkspaceId,
    rules: ReviewRulesValues,
    now: Date,
    tx?: Transaction,
  ): Promise<void> {
    await executorOf(this.db, tx)
      .insert(reviewRules)
      .values({
        workspaceId,
        highlightAbove: rules.highlightAbove,
        requireReviewBelow: rules.requireReviewBelow,
        requireClarifyingQuestion: rules.requireClarifyingQuestion,
        requireOverrideReason: rules.requireOverrideReason,
        secondApproverChapters: [...rules.secondApproverChapters],
        createdAt: now,
        updatedAt: now,
      });
  }
}
