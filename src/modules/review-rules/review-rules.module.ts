import { Module } from "@nestjs/common";
import { ReviewRulesRepository } from "./review-rules.repository.js";
import { ReviewRulesService } from "./review-rules.service.js";

// Not global. The repository stays private, other modules use the service.
@Module({
  providers: [ReviewRulesRepository, ReviewRulesService],
  exports: [ReviewRulesService],
})
export class ReviewRulesModule {}
