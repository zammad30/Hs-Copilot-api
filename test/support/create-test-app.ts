import type { Type } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createApp } from "../../src/app.factory.js";
import { loadEnv } from "../../src/config/load-env.js";

export interface TestAppOptions {
  corsOrigins?: readonly string[];
  extraModules?: Type<unknown>[];
}

// Same factory as main.ts. The config goes through the real env schema too.
export async function createTestApp(options: TestAppOptions = {}): Promise<NestExpressApplication> {
  const config = loadEnv({
    NODE_ENV: "test",
    CORS_ORIGINS: (options.corsOrigins ?? []).join(","),
  });
  return createApp(config, { extraModules: options.extraModules });
}
