import { Controller, HttpCode, Module, Post } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import type { CanActivate } from "@nestjs/common";
import { Public } from "../../src/common/decorators/public.decorator.js";
import { AppError } from "../../src/common/errors/app-error.js";

// Stand-in for the auth route that does not exist yet: accept-invite (3l).
// POST /auth/sign-in, /auth/sign-up and /auth/reset are real.
// Delete this file when the real controllers have their own rate limit e2e tests.
@Public()
@Controller("auth")
class FakeAuthController {
  @Post("accept-invite")
  @HttpCode(200)
  acceptInvite(): { ok: true } {
    return { ok: true };
  }
}

@Module({ controllers: [FakeAuthController] })
export class FakeAuthRoutesModule {}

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
