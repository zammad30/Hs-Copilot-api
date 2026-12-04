import { Module } from "@nestjs/common";
import { UsageRepository } from "./usage.repository.js";
import { WorkspaceRepository } from "./workspaces.repository.js";
import { WorkspacesService } from "./workspaces.service.js";

// Not global. The repositories stay private, other modules use the service.
@Module({
  providers: [WorkspaceRepository, UsageRepository, WorkspacesService],
  exports: [WorkspacesService],
})
export class WorkspacesModule {}
