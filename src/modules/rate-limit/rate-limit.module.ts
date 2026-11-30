import { Module, RequestMethod } from "@nestjs/common";
import type { MiddlewareConsumer, NestModule } from "@nestjs/common";
import { ClockModule } from "../../common/time/clock.module.js";
import { createRateLimitMiddleware } from "./rate-limit.middleware.js";
import { RateLimitRepository } from "./rate-limit.repository.js";
import { RATE_LIMITED_ROUTES } from "./rate-limit.routes.js";
import { RateLimitService } from "./rate-limit.service.js";

// Not imported by AppModule yet: task 3g adds it together with the first real
// route (sign-in). Until then only tests import it.
@Module({
  imports: [ClockModule],
  providers: [RateLimitRepository, RateLimitService],
})
export class RateLimitModule implements NestModule {
  constructor(private readonly service: RateLimitService) {}

  configure(consumer: MiddlewareConsumer): void {
    for (const route of RATE_LIMITED_ROUTES) {
      consumer
        .apply(createRateLimitMiddleware(this.service, route.scope))
        .forRoutes({ path: route.path, method: RequestMethod.POST });
    }
  }
}
