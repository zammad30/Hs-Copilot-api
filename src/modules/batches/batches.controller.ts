import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Response } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { runAfterResponse } from "../../common/http/after-response.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { listClassificationsQuerySchema } from "../classifications/classifications-collection.schemas.js";
import type { ListClassificationsQuery } from "../classifications/classifications-collection.schemas.js";
import type { ClassificationListResponse } from "../classifications/classifications-collection.service.js";
import { BatchProcessor } from "./batch-processor.js";
import { batchUploadOptions } from "./batch-upload.js";
import type { UploadedCsvFile } from "./batch-upload.js";
import { BatchesService } from "./batches.service.js";
import type { BatchOutcome } from "./batches.service.js";
import { bulkApproveSchema, createBatchSchema } from "./batches.schemas.js";
import type {
  BatchResponse,
  BulkApproveInput,
  BulkApproveResponse,
  CreateBatchInput,
} from "./batches.schemas.js";

// Every signed-in role uploads, reads, pauses and resumes. Bulk approve is for
// reviewer and admin (contract, Roles). Guards run before the upload interceptor, so
// an unauthenticated request never buffers a file. The processor starts after the
// response, never inside it.
@Controller("batches")
export class BatchesController {
  constructor(
    private readonly batches: BatchesService,
    private readonly processor: BatchProcessor,
  ) {}

  private afterResponse<T>(
    response: Response,
    user: AuthenticatedUser,
    batchId: string,
    outcome: BatchOutcome<T>,
    isWrite: boolean,
  ): T {
    if (outcome.shouldProcess) {
      runAfterResponse(response, "Batch processing", () =>
        this.processor.run(user.workspaceId, batchId),
      );
    }
    if (isWrite) {
      runAfterResponse(response, "Empty batch cleanup", () =>
        this.batches.cleanupEmptyIfDue(user.workspaceId),
      );
    }
    return outcome.body;
  }

  @Post()
  @UseInterceptors(FileInterceptor("file", batchUploadOptions))
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: UploadedCsvFile | undefined,
    @Body({ schema: createBatchSchema }) body: CreateBatchInput,
    @Res({ passthrough: true }) response: Response,
  ): Promise<BatchResponse> {
    const outcome = await this.batches.create(user, file, body);
    return this.afterResponse(response, user, outcome.body.id, outcome, true);
  }

  @Get(":id")
  async get(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<BatchResponse> {
    return this.afterResponse(response, user, id, await this.batches.get(user, id), false);
  }

  @Get(":id/items")
  async items(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Query({ schema: listClassificationsQuerySchema }) query: ListClassificationsQuery,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ClassificationListResponse> {
    return this.afterResponse(response, user, id, await this.batches.items(user, id, query), false);
  }

  @Post(":id/pause")
  @HttpCode(200)
  async pause(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<BatchResponse> {
    return this.afterResponse(
      response,
      user,
      id,
      await this.batches.setPaused(user, id, true),
      true,
    );
  }

  @Post(":id/resume")
  @HttpCode(200)
  async resume(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<BatchResponse> {
    return this.afterResponse(
      response,
      user,
      id,
      await this.batches.setPaused(user, id, false),
      true,
    );
  }

  @Roles("reviewer", "admin")
  @Post(":id/bulk-approve")
  @HttpCode(200)
  async bulkApprove(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body({ schema: bulkApproveSchema }) body: BulkApproveInput,
    @Res({ passthrough: true }) response: Response,
  ): Promise<BulkApproveResponse> {
    const result = await this.batches.bulkApprove(user, id, body.minConfidence);
    runAfterResponse(response, "Empty batch cleanup", () =>
      this.batches.cleanupEmptyIfDue(user.workspaceId),
    );
    return result;
  }
}
