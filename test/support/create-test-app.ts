import type { Type } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createApp } from "../../src/app.factory.js";
import { Clock } from "../../src/common/time/clock.js";
import { loadEnv } from "../../src/config/load-env.js";
import { FakeDatabaseModule } from "./fake-database.module.js";
import type { FakeExecute } from "./fake-database.module.js";
import type { FakeClock } from "./fake-clock.js";

export const TEST_DATABASE_URL = "postgresql://test:test@127.0.0.1:5432/test";

// The one allowed frontend origin of a test app unless the test passes its own.
export const TEST_ORIGIN = "https://app.example.test";

export interface TestAppOptions {
  // Default: [TEST_ORIGIN]. An empty list means every non-GET request gets 403.
  corsOrigins?: readonly string[];
  extraModules?: Type<unknown>[];
  databaseExecute?: FakeExecute;
  // The URL of a database from createTestDatabase(). When set, the app uses the
  // real DatabaseModule against it. When not set, the database is a fake.
  databaseUrl?: string;
  // TRUST_PROXY_HOPS. Default 0.
  trustProxyHops?: number;
  // PASSWORD_HASH_LOG_N. Default 10 (N=1024), so tests that hash stay fast.
  passwordHashLogN?: number;
  // DATABASE_CONNECTION_TIMEOUT_MS (the schema allows 1000 to 60000). Default:
  // the schema default. Used by tests that point the app at a server that
  // never answers.
  databaseConnectionTimeoutMs?: number;
  // Takes over the time of the app's Clock. The app must have a module that
  // imports ClockModule, otherwise there is no Clock to take over.
  clock?: FakeClock;
}

// Same factory as main.ts. The config goes through the real env schema too.
export async function createTestApp(options: TestAppOptions = {}): Promise<NestExpressApplication> {
  const config = loadEnv({
    NODE_ENV: "test",
    CORS_ORIGINS: (options.corsOrigins ?? [TEST_ORIGIN]).join(","),
    DATABASE_URL: options.databaseUrl ?? TEST_DATABASE_URL,
    TRUST_PROXY_HOPS: String(options.trustProxyHops ?? 0),
    PASSWORD_HASH_LOG_N: String(options.passwordHashLogN ?? 10),
    ...(options.databaseConnectionTimeoutMs === undefined
      ? {}
      : { DATABASE_CONNECTION_TIMEOUT_MS: String(options.databaseConnectionTimeoutMs) }),
  });
  const app = await createApp(config, {
    extraModules: options.extraModules,
    databaseModuleForTests:
      options.databaseUrl === undefined
        ? FakeDatabaseModule.forTest(options.databaseExecute)
        : undefined,
  });
  const fakeClock = options.clock;
  if (fakeClock !== undefined) {
    vi.spyOn(app.get(Clock, { strict: false }), "now").mockImplementation(() => fakeClock.now());
  }
  return app;
}
