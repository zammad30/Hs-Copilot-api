import { Module } from "@nestjs/common";
import { AuthModule } from "./modules/auth/auth.module.js";
import { BatchesModule } from "./modules/batches/batches.module.js";
import { ClassificationsModule } from "./modules/classifications/classifications.module.js";
import { ExportModule } from "./modules/export/export.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { MeModule } from "./modules/me/me.module.js";
import { MembersModule } from "./modules/members/members.module.js";
import { OnboardingModule } from "./modules/onboarding/onboarding.module.js";
import { PlansModule } from "./modules/plans/plans.module.js";
import { ReviewRulesModule } from "./modules/review-rules/review-rules.module.js";
import { RateLimitModule } from "./modules/rate-limit/rate-limit.module.js";
import { WorkspacesModule } from "./modules/workspaces/workspaces.module.js";

@Module({
  imports: [
    RateLimitModule,
    HealthModule,
    AuthModule,
    MeModule,
    MembersModule,
    PlansModule,
    WorkspacesModule,
    ReviewRulesModule,
    ClassificationsModule,
    BatchesModule,
    ExportModule,
    OnboardingModule,
  ],
})
export class AppModule {}
