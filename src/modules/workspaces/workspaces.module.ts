import { Module } from "@nestjs/common";
import { ClockModule } from "../../common/time/clock.module.js";
import { MembersModule } from "../members/members.module.js";
import { PlansModule } from "../plans/plans.module.js";
import { UsageRepository } from "./usage.repository.js";
import { UsageService } from "./usage.service.js";
import { WorkspacesController } from "./workspaces.controller.js";
import { WorkspaceRepository } from "./workspaces.repository.js";
import { WorkspacesService } from "./workspaces.service.js";

// Not global. The repositories stay private, other modules use the services.
// MembersModule gives the one seat count and PlansModule the limits. Members
// never imports this module, so there is no cycle (docs/architecture.md,
// section 4, rule 2). UsageService counts a creation against the plan inside the
// caller's transaction (classifications, later batches).
@Module({
  imports: [ClockModule, MembersModule, PlansModule],
  controllers: [WorkspacesController],
  providers: [WorkspaceRepository, UsageRepository, WorkspacesService, UsageService],
  exports: [WorkspacesService, UsageService],
})
export class WorkspacesModule {}
