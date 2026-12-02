import { Module } from "@nestjs/common";
import { AuthModule } from "./modules/auth/auth.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { MeModule } from "./modules/me/me.module.js";
import { MembersModule } from "./modules/members/members.module.js";
import { OnboardingModule } from "./modules/onboarding/onboarding.module.js";
import { PlansModule } from "./modules/plans/plans.module.js";
import { RateLimitModule } from "./modules/rate-limit/rate-limit.module.js";

@Module({
  imports: [
    RateLimitModule,
    HealthModule,
    AuthModule,
    MeModule,
    MembersModule,
    PlansModule,
    OnboardingModule,
  ],
})
export class AppModule {}
