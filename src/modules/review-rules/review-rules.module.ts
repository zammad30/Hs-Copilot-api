import { Module } from "@nestjs/common";
import { ClockModule } from "../../common/time/clock.module.js";
import { WorkspacesModule } from "../workspaces/workspaces.module.js";
import { ReviewRulesController } from "./review-rules.controller.js";
import { ReviewRulesRepository } from "./review-rules.repository.js";
import { ReviewRulesService } from "./review-rules.service.js";

// Not global. The repository stays private, other modules use the service.
// WorkspacesModule gives the plan limits for the second approver gate. Workspaces
// never imports this module, so there is no cycle (docs/architecture.md, section
// 4, rule 2).
@Module({
  imports: [ClockModule, WorkspacesModule],
  controllers: [ReviewRulesController],
  providers: [ReviewRulesRepository, ReviewRulesService],
  exports: [ReviewRulesService],
})
export class ReviewRulesModule {}
