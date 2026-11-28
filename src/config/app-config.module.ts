import { Module } from "@nestjs/common";
import type { DynamicModule } from "@nestjs/common";
import { APP_CONFIG } from "./app-config.js";
import type { AppConfig } from "./app-config.js";

// Global infrastructure module (see docs/architecture.md, module rule 6). The
// caller validates the config with loadEnv, so the one object reaches both
// configureApp and the DI container.
@Module({})
export class AppConfigModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppConfigModule,
      global: true,
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}
