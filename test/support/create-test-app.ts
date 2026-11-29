import type { Type } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createApp } from "../../src/app.factory.js";
import { loadEnv } from "../../src/config/load-env.js";
import { FakeDatabaseModule } from "./fake-database.module.js";
import type { FakeExecute } from "./fake-database.module.js";

export const TEST_DATABASE_URL = "postgresql://test:test@127.0.0.1:5432/test";

export interface TestAppOptions {
  corsOrigins?: readonly string[];
  extraModules?: Type<unknown>[];
  databaseExecute?: FakeExecute;
  // The URL of a database from createTestDatabase(). When set, the app uses the
  // real DatabaseModule against it. When not set, the database is a fake.
  databaseUrl?: string;
}

// Same factory as main.ts. The config goes through the real env schema too.
export async function createTestApp(options: TestAppOptions = {}): Promise<NestExpressApplication> {
  const config = loadEnv({
    NODE_ENV: "test",
    CORS_ORIGINS: (options.corsOrigins ?? []).join(","),
    DATABASE_URL: options.databaseUrl ?? TEST_DATABASE_URL,
  });
  return createApp(config, {
    extraModules: options.extraModules,
    databaseModuleForTests:
      options.databaseUrl === undefined
        ? FakeDatabaseModule.forTest(options.databaseExecute)
        : undefined,
  });
}
