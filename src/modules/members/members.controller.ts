import { Controller, Get, Query } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator.js";
import { pageQuerySchema } from "../../common/http/pagination.js";
import type { PageQuery } from "../../common/http/pagination.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { MembersService } from "./members.service.js";
import type { MemberListResponse } from "./members.schemas.js";

// No @Roles on the list: every signed-in role can view the team (contract,
// Roles). The workspace comes from the session, never from the request.
@Controller("members")
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query({ schema: pageQuerySchema }) query: PageQuery,
  ): Promise<MemberListResponse> {
    return this.members.list(user.workspaceId, query);
  }
}
