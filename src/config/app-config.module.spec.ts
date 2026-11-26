import { Test } from "@nestjs/testing";
import { APP_CONFIG } from "./app-config.js";
import type { AppConfig } from "./app-config.js";
import { AppConfigModule } from "./app-config.module.js";

describe("AppConfigModule", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("provides the validated, frozen config", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("PORT", "4321");
    vi.stubEnv("CORS_ORIGINS", "https://a.test");
    const moduleRef = await Test.createTestingModule({ imports: [AppConfigModule] }).compile();
    const config = moduleRef.get<AppConfig>(APP_CONFIG);
    expect(config).toEqual({ nodeEnv: "test", port: 4321, corsOrigins: ["https://a.test"] });
    expect(Object.isFrozen(config)).toBe(true);
  });
});
