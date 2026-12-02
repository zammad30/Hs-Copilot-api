import { Injectable } from "@nestjs/common";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import type { Transaction } from "../../database/transaction.js";
import { ReviewRulesRepository } from "./review-rules.repository.js";
import type { ReviewRulesValues } from "./review-rules.repository.js";

// Defaults for a new workspace (contract, Review rules). Written out here and
// not left to the database defaults, which are only a safety net.
export const DEFAULT_REVIEW_RULES: ReviewRulesValues = Object.freeze({
  highlightAbove: 90,
  requireReviewBelow: 80,
  requireClarifyingQuestion: true,
  requireOverrideReason: true,
  secondApproverChapters: Object.freeze<string[]>([]),
});

@Injectable()
export class ReviewRulesService {
  constructor(private readonly repository: ReviewRulesRepository) {}

  // The transaction is only passed on.
  async createDefaults(workspaceId: WorkspaceId, now: Date, tx: Transaction): Promise<void> {
    await this.repository.insert(workspaceId, DEFAULT_REVIEW_RULES, now, tx);
  }
}
