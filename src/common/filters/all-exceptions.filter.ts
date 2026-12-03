import { Catch, Logger } from "@nestjs/common";
import type { ArgumentsHost, ExceptionFilter } from "@nestjs/common";
import type { Response } from "express";
import { describeErrorForLog } from "../errors/describe-error-for-log.js";
import { mapException } from "./error-mapping.js";

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const mapped = mapException(exception);

    if (mapped.databaseUnavailableLabel !== undefined) {
      const requestId = String(response.getHeader("X-Request-Id") ?? "unknown");
      this.logger.warn(
        `Database unavailable (${mapped.databaseUnavailableLabel}), request ${requestId}`,
      );
    }
    if (mapped.isUnexpected) {
      const requestId = String(response.getHeader("X-Request-Id") ?? "unknown");
      // A database error is logged by class, code and constraint only: its
      // message can hold the SQL and the parameters (emails, hashes, tokens).
      this.logger.error(`Unexpected error, request ${requestId}`, describeErrorForLog(exception));
    }

    if (response.headersSent) {
      return;
    }
    for (const [name, value] of Object.entries(mapped.headers ?? {})) {
      response.setHeader(name, value);
    }
    response.status(mapped.status).json(mapped.body);
  }
}
