import { Body, Controller, HttpCode, Inject, Logger, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { Public } from "../../common/decorators/public.decorator.js";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import {
  isSecureCookie,
  readSessionToken,
  setSessionCookie,
} from "../../common/http/session-cookie.js";
import { APP_CONFIG } from "../../config/app-config.js";
import type { AppConfig } from "../../config/app-config.js";
import type { AuthResponse } from "../auth/auth.schemas.js";
import { SessionService } from "../auth/session.service.js";
import { signUpSchema } from "./onboarding.schemas.js";
import type { SignUpInput } from "./onboarding.schemas.js";
import { OnboardingService } from "./onboarding.service.js";

const logger = new Logger("OnboardingController");

@Controller("auth")
export class OnboardingController {
  constructor(
    private readonly onboarding: OnboardingService,
    private readonly sessions: SessionService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // Public and rate limited by the middleware of RateLimitModule (scope
  // sign-up), which runs before this. The cookie uses the time of the session row.
  @Public()
  @Post("sign-up")
  @HttpCode(201)
  async signUp(
    @Body({ schema: signUpSchema }) body: SignUpInput,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthResponse> {
    const result = await this.onboarding.signUp(body, readSessionToken(request.headers.cookie));
    setSessionCookie(response, result.token, {
      isSecure: isSecureCookie(this.config.nodeEnv),
      now: result.issuedAt,
    });
    // Same hook as sign-in: only after a session was created, after the response
    // is sent. The service method does not reject, the catch is a last resort.
    response.once("finish", () => {
      this.sessions.sweepExpiredIfDue().catch((error: unknown) => {
        logger.error(`Session sweep failed (code ${readDatabaseErrorCode(error) ?? "none"})`);
      });
    });
    return result.response;
  }
}
