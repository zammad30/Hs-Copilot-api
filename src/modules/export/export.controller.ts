import { Controller, Get, Logger, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CurrentUser } from "../../common/decorators/current-user.decorator.js";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { exportClassificationsQuerySchema } from "../classifications/classifications-collection.schemas.js";
import type { ExportClassificationsQuery } from "../classifications/classifications-collection.schemas.js";
import { ExportService } from "./export.service.js";

// Every signed-in role can export (contract, Roles). The response is streamed, so the
// handler writes to the response itself. Errors before the first byte are thrown and
// reach the global filter like any other error.
@Controller("export")
export class ExportController {
  private readonly logger = new Logger(ExportController.name);

  constructor(private readonly exports: ExportService) {}

  @Get("classifications")
  async classifications(
    @CurrentUser() user: AuthenticatedUser,
    @Query({ schema: exportClassificationsQuerySchema }) query: ExportClassificationsQuery,
    @Res() response: Response,
  ): Promise<void> {
    const download = await this.exports.open(user, query);
    response.status(200);
    response.setHeader("Content-Type", "text/csv; charset=utf-8");
    response.setHeader("Content-Disposition", `attachment; filename="${download.filename}"`);
    response.setHeader("Cache-Control", "no-store");
    if (download.isTruncated) {
      response.setHeader("X-Export-Truncated", "true");
    }
    try {
      await pipeline(Readable.from(download.body, { objectMode: false }), response);
    } catch (error: unknown) {
      // Headers are out and the file is partial: the pipeline already destroyed the
      // response, which ends the connection, so the client sees a failed download and
      // not a short file that looks complete. Only the code is logged, a message can
      // hold SQL or parameters.
      this.logger.error(`Export stream failed (code ${readDatabaseErrorCode(error) ?? "none"})`);
    }
  }
}
