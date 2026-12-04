import { Body, Controller, Get, Put } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { ReviewRulesService } from "./review-rules.service.js";
import { updateReviewRulesSchema } from "./review-rules.schemas.js";
import type { ReviewRulesResponse, UpdateReviewRulesInput } from "./review-rules.schemas.js";

@Controller("review-rules")
export class ReviewRulesController {
  constructor(private readonly reviewRules: ReviewRulesService) {}

  // No @Roles: every signed-in role can view the rules (contract, Roles). The
  // workspace comes from the session.
  @Get()
  get(@CurrentUser() user: AuthenticatedUser): Promise<ReviewRulesResponse> {
    return this.reviewRules.get(user.workspaceId);
  }

  // Admin only. The guard checks the role before the body schema runs.
  @Roles("admin")
  @Put()
  replace(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: updateReviewRulesSchema }) body: UpdateReviewRulesInput,
  ): Promise<ReviewRulesResponse> {
    return this.reviewRules.replace(user.workspaceId, body);
  }
}
