import { Module } from "@nestjs/common";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { ClockModule } from "../../common/time/clock.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { MembersModule } from "../members/members.module.js";
import { ReviewRulesModule } from "../review-rules/review-rules.module.js";
import { WorkspacesModule } from "../workspaces/workspaces.module.js";
import { OnboardingController } from "./onboarding.controller.js";
import { OnboardingService } from "./onboarding.service.js";

// Not global, and nothing imports it. It writes the tables of four modules in
// one transaction through their exported services.
@Module({
  imports: [AuthModule, WorkspacesModule, MembersModule, ReviewRulesModule, ClockModule],
  controllers: [OnboardingController],
  // IdGenerator is a plain provider here, not a global module.
  providers: [OnboardingService, IdGenerator],
})
export class OnboardingModule {}
