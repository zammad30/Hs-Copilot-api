import { Controller, Get } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { WorkspacesService } from "./workspaces.service.js";
import type { WorkspaceResponse } from "./workspaces.schemas.js";

@Controller("workspace")
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  // No @Roles: every signed-in role can view the workspace (contract, Roles). The
  // workspace comes from the session, never from the request.
  @Get()
  get(@CurrentUser() user: AuthenticatedUser): Promise<WorkspaceResponse> {
    return this.workspaces.get(user.workspaceId);
  }
}
