import { Body, Controller, HttpCode, Inject, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { Public } from "../../common/decorators/public.decorator.js";
import {
  clearSessionCookie,
  isSecureCookie,
  readSessionToken,
} from "../../common/http/session-cookie.js";
import { APP_CONFIG } from "../../config/app-config.js";
import type { AppConfig } from "../../config/app-config.js";
import { resetSchema } from "./auth.schemas.js";
import type { ResetInput, ResetResponse } from "./auth.schemas.js";
import { AuthService } from "./auth.service.js";
import { SessionService } from "./session.service.js";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // Public, always 204 and always a clearing cookie. The cookie is set before the
  // service runs, so it is also sent when the delete fails (the error response
  // keeps the header). Not rate limited.
  @Public()
  @Post("sign-out")
  @HttpCode(204)
  async signOut(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    clearSessionCookie(response, { isSecure: isSecureCookie(this.config.nodeEnv) });
    await this.sessions.signOut(readSessionToken(request.headers.cookie));
  }

  // Public and rate limited by the middleware of RateLimitModule (scope reset).
  // The body is validated (strict, a valid email) and then not used: the answer
  // is the same for every address.
  @Public()
  @Post("reset")
  @HttpCode(200)
  reset(@Body({ schema: resetSchema }) _body: ResetInput): ResetResponse {
    return this.auth.requestPasswordReset();
  }
}
