import { Module } from "@nestjs/common";
import { APP_CONFIG } from "./app-config.js";
import type { AppConfig } from "./app-config.js";
import { loadEnv } from "./load-env.js";

// main.ts has already validated the same environment, so this cannot fail at runtime.
@Module({
  providers: [{ provide: APP_CONFIG, useFactory: (): AppConfig => loadEnv(process.env) }],
  exports: [APP_CONFIG],
})
export class AppConfigModule {}
