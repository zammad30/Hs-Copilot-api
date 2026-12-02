import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { ClockModule } from "../../common/time/clock.module.js";
import { AuthController } from "./auth.controller.js";
import { AuthGuard } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import { PasswordHasher } from "./password-hasher.service.js";
import { SessionRepository } from "./session.repository.js";
import { SessionService } from "./session.service.js";

// Not global. The guard it registers is global, because APP_GUARD always is.
@Module({
  imports: [ClockModule],
  controllers: [AuthController],
  // IdGenerator is a plain provider here, not a global module.
  providers: [
    AuthService,
    IdGenerator,
    PasswordHasher,
    SessionRepository,
    SessionService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [AuthService, SessionService, PasswordHasher],
})
export class AuthModule {}
