import { createParamDecorator } from "@nestjs/common";
import type { ExecutionContext } from "@nestjs/common";
import type { Request } from "express";
import { requireRequestUser } from "../http/request-user.js";
import type { AuthenticatedUser } from "../http/request-user.js";

// The signed-in user of the request. Only for routes behind the AuthGuard (not
// @Public). userId and workspaceId always come from here, never from the client.
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedUser =>
    requireRequestUser(context.switchToHttp().getRequest<Request>()),
);
