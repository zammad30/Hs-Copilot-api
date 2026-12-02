import { Module } from "@nestjs/common";
import { WorkspaceRepository } from "./workspaces.repository.js";
import { WorkspacesService } from "./workspaces.service.js";

// Not global. The repository stays private, other modules use the service.
@Module({
  providers: [WorkspaceRepository, WorkspacesService],
  exports: [WorkspacesService],
})
export class WorkspacesModule {}
