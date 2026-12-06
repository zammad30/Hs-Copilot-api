import { Module } from "@nestjs/common";
import { ClockModule } from "../../common/time/clock.module.js";
import { TariffModule } from "../tariff/tariff.module.js";
import { WorkspacesModule } from "../workspaces/workspaces.module.js";
import { AgentRunsController } from "./agent-runs.controller.js";
import { AgentRunRepository } from "./agent-runs.repository.js";
import { AgentRunsService } from "./agent-runs.service.js";
import { ClassificationEngine } from "./classification-engine.js";
import { StubClassificationEngine } from "./stub-classification-engine.js";

// Not global. The repository stays private. ClassificationEngine is the seam to
// the AI service: Phase 5 binds the stub, Phase 8 binds the FastAPI client here
// and nowhere else. WorkspacesModule gives the plan retention for the expiry of
// a run, and TariffModule the real tariff lines the stub engine searches. Neither
// imports this module, so there is no cycle.
@Module({
  imports: [ClockModule, WorkspacesModule, TariffModule],
  controllers: [AgentRunsController],
  providers: [
    AgentRunRepository,
    AgentRunsService,
    { provide: ClassificationEngine, useClass: StubClassificationEngine },
  ],
  exports: [AgentRunsService, ClassificationEngine],
})
export class AgentRunsModule {}
