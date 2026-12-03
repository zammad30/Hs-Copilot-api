import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import type { CanActivate } from "@nestjs/common";
import { AppError } from "../../src/common/errors/app-error.js";

// All four rate-limited auth routes are real now (sign-in, sign-up, reset and
// accept-invite). Only the guard below is left in this file.
class AlwaysUnauthenticatedGuard implements CanActivate {
  canActivate(): never {
    throw new AppError(401, "unauthenticated", "Authentication required");
  }
}

// An APP_GUARD that answers 401 to everything, to show that the rate limit
// answers 429 before it. It is imported after RateLimitModule (the first import
// of AppModule), so only that order is tested.
@Module({ providers: [{ provide: APP_GUARD, useClass: AlwaysUnauthenticatedGuard }] })
export class AlwaysUnauthenticatedGuardModule {}
