import { Inject, Injectable, Module } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { APP_CONFIG } from "./app-config.js";
import type { AppConfig } from "./app-config.js";
import { AppConfigModule } from "./app-config.module.js";
import { loadEnv } from "./load-env.js";

@Injectable()
class ProbeService {
  constructor(@Inject(APP_CONFIG) readonly config: AppConfig) {}
}

// Deliberately does not import AppConfigModule.
@Module({ providers: [ProbeService] })
class ProbeModule {}

describe("AppConfigModule.forRoot", () => {
  const config = loadEnv({
    NODE_ENV: "test",
    PORT: "4321",
    CORS_ORIGINS: "https://a.test",
    DATABASE_URL: "postgresql://u:p@localhost:5432/db",
  });

  it("provides the exact config object it was given", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule.forRoot(config)],
    }).compile();
    expect(moduleRef.get<AppConfig>(APP_CONFIG)).toBe(config);
  });

  it("is global: a module that does not import it can inject APP_CONFIG", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule.forRoot(config), ProbeModule],
    }).compile();
    expect(moduleRef.get(ProbeService).config).toBe(config);
  });
});
