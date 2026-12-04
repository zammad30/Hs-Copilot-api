import { Controller, Delete, Get, HttpCode, Param, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { runAfterResponse } from "../../common/http/after-response.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { ClassificationsCollectionService } from "./classifications-collection.service.js";
import type { ClassificationListResponse } from "./classifications-collection.service.js";
import { listClassificationsQuerySchema } from "./classifications-collection.schemas.js";
import type { ListClassificationsQuery } from "./classifications-collection.schemas.js";
import { ClassificationsService } from "./classifications.service.js";

@Controller("classifications")
export class ClassificationsCollectionController {
  constructor(
    private readonly collection: ClassificationsCollectionService,
    private readonly classifications: ClassificationsService,
  ) {}

  // Every signed-in role can list (contract, Roles). The workspace comes from the
  // session.
  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query({ schema: listClassificationsQuerySchema }) query: ListClassificationsQuery,
  ): Promise<ClassificationListResponse> {
    return this.collection.list(user, query);
  }

  // Reviewer and admin only, 204 with no body. The id is a plain string: a
  // malformed id is a 404 decided by the service. The cleanup of expired records
  // runs after the response is sent, only when the delete succeeded.
  @Roles("reviewer", "admin")
  @Delete(":id")
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.collection.remove(user, id);
    runAfterResponse(response, "Classification cleanup", () =>
      this.classifications.cleanupExpiredIfDue(user.workspaceId),
    );
  }
}
