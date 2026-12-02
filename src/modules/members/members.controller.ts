import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Query } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { pageQuerySchema } from "../../common/http/pagination.js";
import type { PageQuery } from "../../common/http/pagination.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { MembersService } from "./members.service.js";
import { updateMemberRoleSchema } from "./members.schemas.js";
import type {
  MemberListResponse,
  MemberResponse,
  UpdateMemberRoleInput,
} from "./members.schemas.js";

@Controller("members")
export class MembersController {
  constructor(private readonly members: MembersService) {}

  // No @Roles on the list: every signed-in role can view the team (contract,
  // Roles). The workspace comes from the session, never from the request.
  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query({ schema: pageQuerySchema }) query: PageQuery,
  ): Promise<MemberListResponse> {
    return this.members.list(user.workspaceId, query);
  }

  // Admin only. The id is a plain string here: a malformed id is a 404, and the
  // service answers it after the body schema has run (the 422 of a bad body comes
  // first, contract, order of checks).
  @Roles("admin")
  @Patch(":id")
  changeRole(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: updateMemberRoleSchema }) body: UpdateMemberRoleInput,
    @Param("id") id: string,
  ): Promise<MemberResponse> {
    return this.members.changeRole(user, id, body.role);
  }

  // Admin only, 204 with no body. The id is checked in the service like for
  // PATCH. The workspace and the current user come from the session.
  @Roles("admin")
  @Delete(":id")
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string): Promise<void> {
    await this.members.remove(user.workspaceId, user.userId, id);
  }
}
