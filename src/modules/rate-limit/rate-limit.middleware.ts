import { Logger } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import { RateLimitedError } from "../../common/errors/app-error.js";
import { RateLimitService } from "./rate-limit.service.js";
import type { RateLimitScope } from "./rate-limit.routes.js";

const logger = new Logger("RateLimit");

// Express middleware, so it runs before every guard, pipe and interceptor no
// matter in which order the modules were imported (docs/architecture.md,
// section 12). It does not throw: an error goes to next(), and the global
// filter turns it into the contract body. A counter failure is not caught, so
// the route is not served (fail closed).
export function createRateLimitMiddleware(service: RateLimitService, scope: RateLimitScope) {
  async function handle(req: Request, res: Response, next: NextFunction): Promise<void> {
    const decision = await service.hit(scope, req.ip);
    // After the response is sent, so the cleanup can never slow the request.
    res.once("finish", () => {
      service.cleanUpIfDue().catch((error: unknown) => {
        logger.error(`Cleanup failed (code ${readDatabaseErrorCode(error) ?? "none"})`);
      });
    });
    if (decision.isAllowed) {
      next();
      return;
    }
    next(new RateLimitedError(decision.retryAfterSeconds));
  }

  return (req: Request, res: Response, next: NextFunction): void => {
    handle(req, res, next).catch(next);
  };
}
