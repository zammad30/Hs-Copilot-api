import { Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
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

const RETURNED_COLUMNS = {
  highlightAbove: reviewRules.highlightAbove,
  requireReviewBelow: reviewRules.requireReviewBelow,
  requireClarifyingQuestion: reviewRules.requireClarifyingQuestion,
  requireOverrideReason: reviewRules.requireOverrideReason,
  secondApproverChapters: reviewRules.secondApproverChapters,
} as const;

// Owner of the review_rules table. One row per workspace, so the workspace id is
// the primary key and every method is scoped by it.
@Injectable()
export class ReviewRulesRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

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

  async find(workspaceId: WorkspaceId, tx?: Transaction): Promise<ReviewRulesValues | undefined> {
    const rows = await executorOf(this.db, tx)
      .select(RETURNED_COLUMNS)
      .from(reviewRules)
      .where(eq(reviewRules.workspaceId, workspaceId))
      .limit(1);
    return rows[0];
  }

  // PUT replaces every field. A plain UPDATE of the one row of this workspace:
  // two admins saving at the same moment is last write wins. Returns the stored
  // values, or undefined when the workspace has no row.
  async replace(
    workspaceId: WorkspaceId,
    rules: ReviewRulesValues,
    now: Date,
    tx?: Transaction,
  ): Promise<ReviewRulesValues | undefined> {
    const rows = await executorOf(this.db, tx)
      .update(reviewRules)
      .set({
        highlightAbove: rules.highlightAbove,
        requireReviewBelow: rules.requireReviewBelow,
        requireClarifyingQuestion: rules.requireClarifyingQuestion,
        requireOverrideReason: rules.requireOverrideReason,
        secondApproverChapters: [...rules.secondApproverChapters],
        updatedAt: now,
      })
      .where(eq(reviewRules.workspaceId, workspaceId))
      .returning(RETURNED_COLUMNS);
    return rows[0];
  }
}
