import { Injectable } from "@nestjs/common";
import { AppError, PlanLimitReachedError } from "../../common/errors/app-error.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { Clock } from "../../common/time/clock.js";
import type { Transaction } from "../../database/transaction.js";
import { WorkspacesService } from "../workspaces/workspaces.service.js";
import { ReviewRulesRepository } from "./review-rules.repository.js";
import type { ReviewRulesValues } from "./review-rules.repository.js";
import { reviewRulesResponseSchema } from "./review-rules.schemas.js";
import type { ReviewRulesResponse, UpdateReviewRulesInput } from "./review-rules.schemas.js";

// Defaults for a new workspace (contract, Review rules). Written out here and
// not left to the database defaults, which are only a safety net.
export const DEFAULT_REVIEW_RULES: ReviewRulesValues = Object.freeze({
  highlightAbove: 90,
  requireReviewBelow: 80,
  requireClarifyingQuestion: true,
  requireOverrideReason: true,
  secondApproverChapters: Object.freeze<string[]>([]),
});

function toResponse(values: ReviewRulesValues): ReviewRulesResponse {
  return reviewRulesResponseSchema.parse({
    ...values,
    secondApproverChapters: [...values.secondApproverChapters],
  });
}

@Injectable()
export class ReviewRulesService {
  constructor(
    private readonly repository: ReviewRulesRepository,
    private readonly workspaces: WorkspacesService,
    private readonly clock: Clock,
  ) {}

  // The transaction is only passed on.
  async createDefaults(workspaceId: WorkspaceId, now: Date, tx: Transaction): Promise<void> {
    await this.repository.insert(workspaceId, DEFAULT_REVIEW_RULES, now, tx);
  }

  // The rules of the session's workspace, for GET and for the modules above (the
  // decision rules of classifications read them). Every workspace has a row from
  // sign-up on, so a missing row is a 404 like any missing record.
  async get(workspaceId: WorkspaceId): Promise<ReviewRulesResponse> {
    const values = await this.repository.find(workspaceId);
    if (values === undefined) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    return toResponse(values);
  }

  // PUT replaces every field. The shape and the two cross-field rules are already
  // checked by the schema (422 comes first). The plan gate comes last, as the
  // contract orders 403 plan_limit_reached after 422: a non-empty chapter list
  // needs a plan with the second approver. The feature has no counter, so the
  // limit and the used count are both 0 (contract, Limit errors).
  async replace(
    workspaceId: WorkspaceId,
    input: UpdateReviewRulesInput,
  ): Promise<ReviewRulesResponse> {
    if (input.secondApproverChapters.length > 0) {
      const { limits } = await this.workspaces.getPlanLimits(workspaceId);
      if (!limits.secondApprover) {
        throw new PlanLimitReachedError("feature", 0, 0);
      }
    }
    const stored = await this.repository.replace(workspaceId, input, this.clock.now());
    if (stored === undefined) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    return toResponse(stored);
  }
}
