import { Body, Controller, HttpCode, Module, Post } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import type { CanActivate } from "@nestjs/common";
import { z } from "zod";
import { Public } from "../../src/common/decorators/public.decorator.js";
import { AppError } from "../../src/common/errors/app-error.js";
import { strictObject } from "../../src/common/pipes/strict-object.js";

const signInSchema = strictObject({ email: z.email(), password: z.string().min(1) });
type SignInBody = z.infer<typeof signInSchema>;

// Stand-ins for the four real auth routes, which come in tasks 3g, 3i and 3l.
// Delete this file when the real controllers have their own rate limit e2e tests.
// Sign-in has a strict body schema, so a test can see a 422.
@Public()
@Controller("auth")
class FakeAuthController {
  @Post("sign-in")
  @HttpCode(200)
  signIn(@Body({ schema: signInSchema }) _body: SignInBody): { ok: true } {
    return { ok: true };
  }

  @Post("sign-up")
  @HttpCode(200)
  signUp(): { ok: true } {
    return { ok: true };
  }

  @Post("reset")
  @HttpCode(200)
  reset(): { ok: true } {
    return { ok: true };
  }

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

// An APP_GUARD that answers 401 to everything. Import it before or after the
// rate limit module to prove that the order of modules does not matter.
@Module({ providers: [{ provide: APP_GUARD, useClass: AlwaysUnauthenticatedGuard }] })
export class AlwaysUnauthenticatedGuardModule {}
