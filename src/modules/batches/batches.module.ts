import { Module } from "@nestjs/common";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { ClockModule } from "../../common/time/clock.module.js";
import { AgentRunsModule } from "../agent-runs/agent-runs.module.js";
import { ClassificationsModule } from "../classifications/classifications.module.js";
import { WorkspacesModule } from "../workspaces/workspaces.module.js";
import { BatchProcessor } from "./batch-processor.js";
import { BatchesController } from "./batches.controller.js";
import { BatchRepository } from "./batches.repository.js";
import { BatchesService } from "./batches.service.js";

// Not global. The repository stays private. ClassificationsModule gives the
// placeholder rows, the item list and the bulk approve, AgentRunsModule the engine
// the processor calls, WorkspacesModule the usage counters. Nothing below imports
// this module, so there is no cycle.
@Module({
  imports: [ClockModule, WorkspacesModule, ClassificationsModule, AgentRunsModule],
  controllers: [BatchesController],
  providers: [BatchRepository, BatchesService, BatchProcessor, IdGenerator],
})
export class BatchesModule {}
