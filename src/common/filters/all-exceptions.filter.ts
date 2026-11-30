import { Catch, Logger } from "@nestjs/common";
import type { ArgumentsHost, ExceptionFilter } from "@nestjs/common";
import type { Response } from "express";
import { mapException } from "./error-mapping.js";

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const mapped = mapException(exception);

    if (mapped.isUnexpected) {
      const requestId = String(response.getHeader("X-Request-Id") ?? "unknown");
      const stack = exception instanceof Error ? exception.stack : String(exception);
      this.logger.error(`Unexpected error, request ${requestId}`, stack);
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
