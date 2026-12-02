import { Injectable } from "@nestjs/common";
import type { CanActivate, ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { IS_PUBLIC_KEY } from "../../common/decorators/public.decorator.js";
import { ROLES_KEY } from "../../common/decorators/roles.decorator.js";
import type { Role } from "../../common/decorators/roles.decorator.js";
import { AppError } from "../../common/errors/app-error.js";
import { setRequestUser } from "../../common/http/request-user.js";
import { readSessionToken } from "../../common/http/session-cookie.js";
import { isRoleAllowed } from "./role-check.js";
import { SessionService } from "./session.service.js";

// The one global guard. Deny by default: only @Public opens a route without a
// session. Order: session (401), then role (403).
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, targets) === true) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const token = readSessionToken(request.headers.cookie);
    const user = token === undefined ? undefined : await this.sessions.authenticate(token);
    if (user === undefined) {
      throw new AppError(401, "unauthenticated", "Authentication required");
    }

    const roles = this.reflector.getAllAndOverride<readonly Role[] | undefined>(ROLES_KEY, targets);
    if (!isRoleAllowed(roles, user.role)) {
      throw new AppError(403, "forbidden", "Forbidden");
    }

    setRequestUser(request, user);
    return true;
  }
}
