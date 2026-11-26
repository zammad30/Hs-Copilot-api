import type { Type } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { AppModule } from "../../src/app.module.js";
import { configureApp } from "../../src/app.setup.js";

export interface TestAppOptions {
  corsOrigins?: readonly string[];
  extraModules?: Type<unknown>[];
}

// Builds the app the same way main.ts does: bodyParser false plus configureApp.
export async function createTestApp(options: TestAppOptions = {}): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule, ...(options.extraModules ?? [])],
  }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
  configureApp(app, { corsOrigins: options.corsOrigins ?? [] });
  await app.init();
  return app;
}
