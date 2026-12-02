import { Module } from "@nestjs/common";
import { AuthModule } from "./modules/auth/auth.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { MeModule } from "./modules/me/me.module.js";

@Module({
  imports: [HealthModule, AuthModule, MeModule],
})
export class AppModule {}
