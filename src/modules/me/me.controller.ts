import { Body, Controller, Get, Patch } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { MeService } from "./me.service.js";
import { updateMeSchema } from "./me.schemas.js";
import type { MeResponse, UpdateMeInput, UpdateMeResponse } from "./me.schemas.js";

// No @Roles: every signed-in role reads and writes its own /me. The user comes
// from the session, never from the query or the body.
@Controller("me")
export class MeController {
  constructor(private readonly meService: MeService) {}

  @Get()
  get(@CurrentUser() user: AuthenticatedUser): MeResponse {
    return this.meService.get(user);
  }

  @Patch()
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: updateMeSchema }) body: UpdateMeInput,
  ): Promise<UpdateMeResponse> {
    return this.meService.updateName(user, body);
  }
}
