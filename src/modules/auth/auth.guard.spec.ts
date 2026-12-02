import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Public } from "../../common/decorators/public.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import type { Role } from "../../common/decorators/roles.decorator.js";
import { getRequestUser } from "../../common/http/request-user.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import { AuthGuard } from "./auth.guard.js";
import type { SessionService } from "./session.service.js";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";

// "this: void" because the specs pass the methods around as plain handlers.
class Routes {
  bare(this: void): void {}

  @Public()
  open(this: void): void {}

  @Roles("admin")
  adminOnly(this: void): void {}
}

@Roles("reviewer", "admin")
class ClassRoles {
  inherits(this: void): void {}

  @Roles("analyst")
  overrides(this: void): void {}
}

function userWithRole(role: Role): AuthenticatedUser {
  return {
    userId: "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11",
    workspaceId: parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22"),
    email: "mina@example.test",
    name: "Mina",
    role,
    workspaceName: "Acme",
  };
}

function setup(user: AuthenticatedUser | undefined) {
  const authenticate = vi.fn<SessionService["authenticate"]>().mockResolvedValue(user);
  const guard = new AuthGuard(new Reflector(), { authenticate } as unknown as SessionService);
  return { guard, authenticate };
}

function contextFor(
  controller: new () => object,
  handler: () => void,
  cookie: string | undefined,
): { context: ExecutionContext; request: { headers: { cookie?: string } } } {
  const request = { headers: { cookie } };
  const context = {
    getHandler: () => handler,
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { context, request };
}

const COOKIE = `hs_session=${TOKEN}`;

describe("AuthGuard", () => {
  it("opens a @Public route without looking at the cookie", async () => {
    const { guard, authenticate } = setup(undefined);
    const { context } = contextFor(Routes, Routes.prototype.open, undefined);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it("denies a bare route without a cookie (deny by default)", async () => {
    const { guard, authenticate } = setup(undefined);
    const { context } = contextFor(Routes, Routes.prototype.bare, undefined);
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 401,
      code: "unauthenticated",
    });
    expect(authenticate).not.toHaveBeenCalled();
  });

  it("denies a bad cookie without asking the service", async () => {
    const { guard, authenticate } = setup(undefined);
    const { context } = contextFor(Routes, Routes.prototype.bare, "hs_session=short");
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 401 });
    expect(authenticate).not.toHaveBeenCalled();
  });

  it("answers 401 when the service finds no session", async () => {
    const { guard, authenticate } = setup(undefined);
    const { context } = contextFor(Routes, Routes.prototype.bare, COOKIE);
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 401 });
    expect(authenticate).toHaveBeenCalledWith(TOKEN);
  });

  it("lets any signed-in role through a bare route and keeps the user for the request", async () => {
    const user = userWithRole("analyst");
    const { guard } = setup(user);
    const { context, request } = contextFor(Routes, Routes.prototype.bare, COOKIE);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(getRequestUser(request)).toBe(user);
  });

  it("answers 403 for a wrong role and does not keep the user", async () => {
    const { guard } = setup(userWithRole("reviewer"));
    const { context, request } = contextFor(Routes, Routes.prototype.adminOnly, COOKIE);
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
      message: "Forbidden",
    });
    expect(getRequestUser(request)).toBeUndefined();
  });

  it("lets the right role through", async () => {
    const { guard } = setup(userWithRole("admin"));
    const { context } = contextFor(Routes, Routes.prototype.adminOnly, COOKIE);
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it("takes @Roles from the class, and a method overrides the class", async () => {
    const analyst = setup(userWithRole("analyst"));
    await expect(
      analyst.guard.canActivate(
        contextFor(ClassRoles, ClassRoles.prototype.inherits, COOKIE).context,
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      analyst.guard.canActivate(
        contextFor(ClassRoles, ClassRoles.prototype.overrides, COOKIE).context,
      ),
    ).resolves.toBe(true);

    const reviewer = setup(userWithRole("reviewer"));
    await expect(
      reviewer.guard.canActivate(
        contextFor(ClassRoles, ClassRoles.prototype.inherits, COOKIE).context,
      ),
    ).resolves.toBe(true);
  });
});
