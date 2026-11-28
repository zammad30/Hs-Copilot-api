import type { DynamicModule, Type } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";
import { configureApp } from "./app.setup.js";
import { notFoundFallbackMiddleware } from "./common/http/not-found-fallback.middleware.js";
import type { AppConfig } from "./config/app-config.js";
import { AppConfigModule } from "./config/app-config.module.js";
import { DatabaseModule } from "./database/database.module.js";

export interface CreateAppOptions {
  extraModules?: Type<unknown>[];
  // For tests only: replaces the real DatabaseModule (for example with a fake).
  // Production code never sets it.
  databaseModuleForTests?: DynamicModule;
}

// The one way to build the app. main.ts and the e2e tests both call it, so the
// tests run the production setup. The returned app is initialised, not listening.
export async function createApp(
  config: AppConfig,
  options: CreateAppOptions = {},
): Promise<NestExpressApplication> {
  const root: DynamicModule = {
    module: AppModule,
    imports: [
      AppConfigModule.forRoot(config),
      options.databaseModuleForTests ?? DatabaseModule.forRoot(config.database),
      ...(options.extraModules ?? []),
    ],
  };
  const app = await NestFactory.create<NestExpressApplication>(root, {
    bodyParser: false,
    abortOnError: false,
    logger: config.nodeEnv === "test" ? false : ["log", "warn", "error"],
  });

  configureApp(app, config);
  await app.init();

  // Express runs middleware in registration order. Nest registers every route
  // during init(), so this one is last and only sees requests no route handled.
  app.use(notFoundFallbackMiddleware);
  return app;
}
