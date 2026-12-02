import { Controller, Get, Module } from "@nestjs/common";
import { CurrentUser } from "../../src/common/decorators/current-user.decorator.js";
import { Public } from "../../src/common/decorators/public.decorator.js";
import { Roles } from "../../src/common/decorators/roles.decorator.js";
import type { AuthenticatedUser } from "../../src/common/http/request-user.js";

// Routes that exist only in tests, to exercise the guard. Real feature routes
// replace them as they arrive. No @Public or @Roles on the first one: it shows
// that a bare route is deny by default and open to every signed-in role.
@Controller("auth-probe")
class AuthProbeController {
  @Get("any")
  any(@CurrentUser() user: AuthenticatedUser): AuthenticatedUser {
    return user;
  }

  @Public()
  @Get("public")
  open(): { ok: true } {
    return { ok: true };
  }

  @Roles("admin")
  @Get("admin")
  adminOnly(): { ok: true } {
    return { ok: true };
  }

  @Roles("reviewer", "admin")
  @Get("deciders")
  deciders(): { ok: true } {
    return { ok: true };
  }
}

@Module({ controllers: [AuthProbeController] })
export class AuthProbeRoutesModule {}
