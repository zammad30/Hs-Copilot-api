import { Module } from "@nestjs/common";
import { AgentRunRepository } from "./agent-runs.repository.js";
import { AgentRunsService } from "./agent-runs.service.js";
import { ClassificationEngine } from "./classification-engine.js";
import { StubClassificationEngine } from "./stub-classification-engine.js";

// Not global. The repository stays private. ClassificationEngine is the seam to
// the AI service: Phase 5 binds the stub, Phase 8 binds the FastAPI client here
// and nowhere else.
@Module({
  providers: [
    AgentRunRepository,
    AgentRunsService,
    { provide: ClassificationEngine, useClass: StubClassificationEngine },
  ],
  exports: [AgentRunsService, ClassificationEngine],
})
export class AgentRunsModule {}
