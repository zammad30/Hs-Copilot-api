import { Module } from "@nestjs/common";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { ClockModule } from "../../common/time/clock.module.js";
import { AgentRunsModule } from "../agent-runs/agent-runs.module.js";
import { MembersModule } from "../members/members.module.js";
import { ReviewRulesModule } from "../review-rules/review-rules.module.js";
import { TariffModule } from "../tariff/tariff.module.js";
import { WorkspacesModule } from "../workspaces/workspaces.module.js";
import { ClassificationBatchRowsService } from "./classification-batch-rows.service.js";
import { ClassificationDecisionsService } from "./classification-decisions.service.js";
import { ClassificationsCollectionController } from "./classifications-collection.controller.js";
import { ClassificationsCollectionService } from "./classifications-collection.service.js";
import { ClassificationsController } from "./classifications.controller.js";
import { ClassificationRepository } from "./classifications.repository.js";
import { ClassificationsService } from "./classifications.service.js";

// Not global. The repository stays private, other modules use the service.
// WorkspacesModule gives the plan limits and the usage count, AgentRunsModule the
// run and the engine, TariffModule the path and the code check, ReviewRulesModule
// the override reason rule and MembersModule the active assignee lookup of the
// decision. IdGenerator is a plain provider, not a global module. Nothing below
// imports this module, so there is no cycle.
@Module({
  imports: [
    ClockModule,
    WorkspacesModule,
    AgentRunsModule,
    TariffModule,
    ReviewRulesModule,
    MembersModule,
  ],
  controllers: [ClassificationsController, ClassificationsCollectionController],
  providers: [
    ClassificationRepository,
    ClassificationsService,
    ClassificationsCollectionService,
    ClassificationDecisionsService,
    ClassificationBatchRowsService,
    IdGenerator,
  ],
  exports: [
    ClassificationsService,
    ClassificationsCollectionService,
    ClassificationBatchRowsService,
  ],
})
export class ClassificationsModule {}
