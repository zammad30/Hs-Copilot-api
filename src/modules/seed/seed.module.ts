import { Module } from "@nestjs/common";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { ClockModule } from "../../common/time/clock.module.js";
import { AgentRunsModule } from "../agent-runs/agent-runs.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { ReviewRulesModule } from "../review-rules/review-rules.module.js";
import { TariffModule } from "../tariff/tariff.module.js";
import { WorkspacesModule } from "../workspaces/workspaces.module.js";
import { SeedRepository } from "./seed.repository.js";
import { SeedService } from "./seed.service.js";

// Only for the db:seed command, never imported by AppModule. It does not import
// DatabaseModule: seed.context.ts adds the database and the config, the way
// app.factory.ts does. AuthModule gives the password hasher, ReviewRulesModule the
// default rules, AgentRunsModule the stub engine and the run rows of the sample
// classifications, TariffModule their paths and WorkspacesModule the usage
// counters.
@Module({
  imports: [
    AuthModule,
    ReviewRulesModule,
    ClockModule,
    AgentRunsModule,
    TariffModule,
    WorkspacesModule,
  ],
  providers: [SeedRepository, SeedService, IdGenerator],
})
export class SeedModule {}
