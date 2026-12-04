import { Body, Controller, Get, Param, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator.js";
import { runAfterResponse } from "../../common/http/after-response.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { ClassificationsService } from "./classifications.service.js";
import { createClassificationSchema } from "./classifications.schemas.js";
import type {
  ClassificationResponse,
  CreateClassificationInput,
  CreateClassificationResponse,
} from "./classifications.schemas.js";

// Every signed-in role creates and reads (contract, Roles). The workspace and the
// creator come from the session, never from the request.
@Controller("classifications")
export class ClassificationsController {
  constructor(private readonly classifications: ClassificationsService) {}

  // 201 is the default status of a POST. The cleanup of expired records runs after
  // the response is sent, only when the creation succeeded.
  @Post()
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: createClassificationSchema }) body: CreateClassificationInput,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CreateClassificationResponse> {
    const created = await this.classifications.create(user, body);
    runAfterResponse(response, "Classification cleanup", () =>
      this.classifications.cleanupExpiredIfDue(user.workspaceId),
    );
    return created;
  }

  // The id is a plain string: a malformed id is a 404 decided by the service.
  @Get(":id")
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
  ): Promise<ClassificationResponse> {
    return this.classifications.get(user, id);
  }
}
