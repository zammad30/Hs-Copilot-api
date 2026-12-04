import { Body, Controller, Get, Patch } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { WorkspacesService } from "./workspaces.service.js";
import { updateWorkspaceSchema } from "./workspaces.schemas.js";
import type { UpdateWorkspaceInput, WorkspaceResponse } from "./workspaces.schemas.js";

@Controller("workspace")
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  // No @Roles: every signed-in role can view the workspace (contract, Roles). The
  // workspace comes from the session, never from the request.
  @Get()
  get(@CurrentUser() user: AuthenticatedUser): Promise<WorkspaceResponse> {
    return this.workspaces.get(user.workspaceId);
  }

  // Admin only (contract, Roles). The role is checked by the guard before the body
  // schema runs, so a reviewer with a bad body gets 403, not 422.
  @Roles("admin")
  @Patch()
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: updateWorkspaceSchema }) body: UpdateWorkspaceInput,
  ): Promise<WorkspaceResponse> {
    return this.workspaces.update(user.workspaceId, body);
  }
}
