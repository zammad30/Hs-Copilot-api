import { Body, Controller, HttpCode, Inject, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { Public } from "../../common/decorators/public.decorator.js";
import { isSecureCookie, readSessionToken } from "../../common/http/session-cookie.js";
import { attachSession } from "../../common/http/session-response.js";
import { APP_CONFIG } from "../../config/app-config.js";
import type { AppConfig } from "../../config/app-config.js";
import type { AuthResponse } from "../auth/auth.schemas.js";
import { SessionService } from "../auth/session.service.js";
import { acceptInviteSchema, signUpSchema } from "./onboarding.schemas.js";
import type { AcceptInviteInput, SignUpInput } from "./onboarding.schemas.js";
import { OnboardingService } from "./onboarding.service.js";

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
    attachSession(response, result, {
      isSecure: isSecureCookie(this.config.nodeEnv),
      sweep: () => this.sessions.sweepExpiredIfDue(),
    });
    return result.response;
  }

  // Public and rate limited by the middleware of RateLimitModule (scope
  // accept-invite), which runs before this. Same cookie and sweep as sign-up.
  @Public()
  @Post("accept-invite")
  @HttpCode(201)
  async acceptInvite(
    @Body({ schema: acceptInviteSchema }) body: AcceptInviteInput,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthResponse> {
    const result = await this.onboarding.acceptInvite(
      body,
      readSessionToken(request.headers.cookie),
    );
    attachSession(response, result, {
      isSecure: isSecureCookie(this.config.nodeEnv),
      sweep: () => this.sessions.sweepExpiredIfDue(),
    });
    return result.response;
  }
}
