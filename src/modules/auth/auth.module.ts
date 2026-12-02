import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ClockModule } from "../../common/time/clock.module.js";
import { AuthController } from "./auth.controller.js";
import { AuthGuard } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import { SessionRepository } from "./session.repository.js";
import { SessionService } from "./session.service.js";

// Not global. The guard it registers is global, because APP_GUARD always is.
@Module({
  imports: [ClockModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    SessionRepository,
    SessionService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [SessionService],
})
export class AuthModule {}
