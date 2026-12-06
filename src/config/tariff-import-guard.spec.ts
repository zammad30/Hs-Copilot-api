import { ConfigError } from "./load-env.js";
import {
  TARIFF_IMPORT_REFUSAL_MESSAGES,
  TariffImportGuardError,
  buildTariffImportAppConfig,
  resolveTariffImportTarget,
} from "./tariff-import-guard.js";

const DIRECT = "postgresql://user:secret-pass@ep-demo.eu-central-1.aws.neon.tech:5432/hs_copilot";

function env(overrides: Record<string, string>): NodeJS.ProcessEnv {
  return { NODE_ENV: "development", DATABASE_DIRECT_URL: DIRECT, ...overrides };
}

describe("resolveTariffImportTarget", () => {
  it("accepts a direct URL and describes host, port and database without the password", () => {
    const target = resolveTariffImportTarget(env({}));

    expect(target.description).toBe(
      "ep-demo.eu-central-1.aws.neon.tech:5432/hs_copilot (NODE_ENV=development)",
    );
    expect(target.description).not.toContain("secret-pass");
  });

  it.each([
    ["NODE_ENV is test", { NODE_ENV: "test" }, "test_env"],
    [
      "the host is pooled",
      { DATABASE_DIRECT_URL: "postgresql://u:p@ep-demo-pooler.neon.tech:5432/hs_copilot" },
      "pooled_host",
    ],
    [
      "the database name looks like a test database",
      { DATABASE_DIRECT_URL: "postgresql://u:p@localhost:5432/hs_copilot_Test_1" },
      "test_database",
    ],
  ] as const)("refuses when %s", (_name, overrides, reason) => {
    let thrown: unknown;
    try {
      resolveTariffImportTarget(env(overrides));
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(TariffImportGuardError);
    expect((thrown as TariffImportGuardError).reason).toBe(reason);
    expect((thrown as TariffImportGuardError).message).toBe(TARIFF_IMPORT_REFUSAL_MESSAGES[reason]);
  });

  it("reports a missing direct URL as a configuration problem", () => {
    expect(() => resolveTariffImportTarget({ NODE_ENV: "development" })).toThrow(ConfigError);
  });
});

describe("buildTariffImportAppConfig", () => {
  it("points the database slice at the direct URL with a long connection timeout", () => {
    const config = buildTariffImportAppConfig({ nodeEnv: "development", directUrl: DIRECT });

    expect(config.database.url).toBe(DIRECT);
    expect(config.database.connectionTimeoutMs).toBe(30000);
    expect(config.corsOrigins).toEqual([]);
  });
});
