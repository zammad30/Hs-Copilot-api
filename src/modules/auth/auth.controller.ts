import { Body, Controller, HttpCode, Inject, Logger, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { Public } from "../../common/decorators/public.decorator.js";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import {
  clearSessionCookie,
  isSecureCookie,
  readSessionToken,
  setSessionCookie,
} from "../../common/http/session-cookie.js";
import { APP_CONFIG } from "../../config/app-config.js";
import type { AppConfig } from "../../config/app-config.js";
import { resetSchema, signInSchema } from "./auth.schemas.js";
import type { AuthResponse, ResetInput, ResetResponse, SignInInput } from "./auth.schemas.js";
import { AuthService } from "./auth.service.js";
import { SessionService } from "./session.service.js";

const logger = new Logger("AuthController");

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

  // Public and rate limited by the middleware of RateLimitModule (scope sign-in),
  // which runs before this. The cookie uses the time of the session row. A
  // cookie that came with the request is only read here, the service decides
  // what to do with it.
  @Public()
  @Post("sign-in")
  @HttpCode(200)
  async signIn(
    @Body({ schema: signInSchema }) body: SignInInput,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthResponse> {
    const result = await this.auth.signIn(body, readSessionToken(request.headers.cookie));
    setSessionCookie(response, result.token, {
      isSecure: isSecureCookie(this.config.nodeEnv),
      now: result.issuedAt,
    });
    // Only after a session was created (a failed sign-in threw above), and after
    // the response is sent, so the sweep can never slow or change it. The service
    // method does not reject, the catch is a last resort.
    response.once("finish", () => {
      this.sessions.sweepExpiredIfDue().catch((error: unknown) => {
        logger.error(`Session sweep failed (code ${readDatabaseErrorCode(error) ?? "none"})`);
      });
    });
    return result.response;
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
