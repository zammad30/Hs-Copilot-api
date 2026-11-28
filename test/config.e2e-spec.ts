import { Inject, Injectable, Module } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createApp } from "../src/app.factory.js";
import { APP_CONFIG } from "../src/config/app-config.js";
import type { AppConfig } from "../src/config/app-config.js";
import { loadEnv } from "../src/config/load-env.js";
import { FakeDatabaseModule } from "./support/fake-database.module.js";
import { TEST_DATABASE_URL } from "./support/create-test-app.js";

@Injectable()
class ProbeService {
  constructor(@Inject(APP_CONFIG) readonly config: AppConfig) {}
}

// Deliberately does not import AppConfigModule.
@Module({ providers: [ProbeService] })
class ProbeModule {}

describe("config reaches the DI container (e2e)", () => {
  const apps: NestExpressApplication[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  async function build(config: AppConfig): Promise<NestExpressApplication> {
    const app = await createApp(config, {
      extraModules: [ProbeModule],
      databaseModuleForTests: FakeDatabaseModule.forTest(),
    });
    apps.push(app);
    return app;
  }

  it("injects the same object that createApp received", async () => {
    const config = loadEnv({
      NODE_ENV: "test",
      CORS_ORIGINS: "https://a.test",
      DATABASE_URL: TEST_DATABASE_URL,
    });
    const app = await build(config);
    expect(app.get(ProbeService).config).toBe(config);
    expect(app.get<AppConfig>(APP_CONFIG)).toBe(config);
  });

  it("keeps two apps in one process on their own configs", async () => {
    const first = loadEnv({
      NODE_ENV: "test",
      CORS_ORIGINS: "https://a.test",
      DATABASE_URL: TEST_DATABASE_URL,
    });
    const second = loadEnv({
      NODE_ENV: "test",
      CORS_ORIGINS: "https://b.test",
      DATABASE_URL: TEST_DATABASE_URL,
    });
    const appOne = await build(first);
    const appTwo = await build(second);
    expect(appOne.get(ProbeService).config).toBe(first);
    expect(appTwo.get(ProbeService).config).toBe(second);
  });
});
