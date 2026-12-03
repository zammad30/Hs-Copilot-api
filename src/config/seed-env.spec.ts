import { ConfigError } from "./load-env.js";
import { buildSeedAppConfig, loadSeedEnv } from "./seed-env.js";

const URL_LOCAL = "postgresql://user:s3cretpass@localhost:5433/hs_copilot_dev";
const PASSWORD = "Demo-Passw0rd!";
const VALID = { DATABASE_DIRECT_URL: URL_LOCAL, SEED_PASSWORD: PASSWORD };

function problemsOf(raw: NodeJS.ProcessEnv): { variable: string; message: string }[] {
  try {
    loadSeedEnv(raw);
  } catch (error) {
    if (error instanceof ConfigError) {
      return [...error.problems];
    }
    throw error;
  }
  throw new Error("expected a ConfigError");
}

describe("loadSeedEnv", () => {
  it("reads the URL, the password and the defaults", () => {
    expect(loadSeedEnv(VALID)).toEqual({
      nodeEnv: "development",
      directUrl: URL_LOCAL,
      password: PASSWORD,
      passwordHashLogN: 17,
    });
  });

  it("reads PASSWORD_HASH_LOG_N", () => {
    expect(loadSeedEnv({ ...VALID, PASSWORD_HASH_LOG_N: "10" }).passwordHashLogN).toBe(10);
  });

  it("takes passwords of exactly 8 and 128 characters", () => {
    expect(loadSeedEnv({ ...VALID, SEED_PASSWORD: "12345678" }).password).toBe("12345678");
    const longest = "p".repeat(128);
    expect(loadSeedEnv({ ...VALID, SEED_PASSWORD: longest }).password).toBe(longest);
  });

  it("keeps the password exactly as set, spaces included", () => {
    expect(loadSeedEnv({ ...VALID, SEED_PASSWORD: "  spaced out  " }).password).toBe(
      "  spaced out  ",
    );
  });

  it.each([
    ["missing", undefined, "is required"],
    ["empty", "", "is required"],
    ["7 characters", "1234567", "must be 8 to 128 characters"],
    ["129 characters", "p".repeat(129), "must be 8 to 128 characters"],
  ])("refuses a SEED_PASSWORD that is %s", (_label, value, message) => {
    const raw: NodeJS.ProcessEnv = { DATABASE_DIRECT_URL: URL_LOCAL };
    if (value !== undefined) {
      raw.SEED_PASSWORD = value;
    }
    expect(problemsOf(raw)).toEqual([{ variable: "SEED_PASSWORD", message }]);
  });

  it("refuses a missing direct URL", () => {
    expect(problemsOf({ SEED_PASSWORD: PASSWORD })).toEqual([
      { variable: "DATABASE_DIRECT_URL", message: "is required" },
    ]);
  });

  it("reports every problem at once", () => {
    const variables = problemsOf({ PASSWORD_HASH_LOG_N: "9" }).map((problem) => problem.variable);
    expect(variables.sort()).toEqual([
      "DATABASE_DIRECT_URL",
      "PASSWORD_HASH_LOG_N",
      "SEED_PASSWORD",
    ]);
  });

  it.each(["9", "19", "abc", "1.5"])("refuses PASSWORD_HASH_LOG_N %s", (value) => {
    expect(problemsOf({ ...VALID, PASSWORD_HASH_LOG_N: value })).toEqual([
      { variable: "PASSWORD_HASH_LOG_N", message: "must be an integer from 10 to 18" },
    ]);
  });

  it("refuses production without verify-full", () => {
    expect(problemsOf({ ...VALID, NODE_ENV: "production" })).toEqual([
      { variable: "DATABASE_DIRECT_URL", message: "must use sslmode=verify-full in production" },
    ]);
  });

  it("refuses a hash cost under 15 in production", () => {
    const raw = {
      NODE_ENV: "production",
      DATABASE_DIRECT_URL: `${URL_LOCAL}?sslmode=verify-full`,
      SEED_PASSWORD: PASSWORD,
      PASSWORD_HASH_LOG_N: "14",
    };
    expect(problemsOf(raw)).toEqual([
      { variable: "PASSWORD_HASH_LOG_N", message: "must be at least 15 in production" },
    ]);
  });

  it("accepts production with verify-full and a cost of 15", () => {
    const env = loadSeedEnv({
      NODE_ENV: "production",
      DATABASE_DIRECT_URL: `${URL_LOCAL}?sslmode=verify-full`,
      SEED_PASSWORD: PASSWORD,
      PASSWORD_HASH_LOG_N: "15",
    });
    expect(env.nodeEnv).toBe("production");
    expect(env.passwordHashLogN).toBe(15);
  });

  it("never puts a value that was read into an error message", () => {
    for (const raw of [
      { DATABASE_DIRECT_URL: "not a url s3cretpass", SEED_PASSWORD: "short" },
      { ...VALID, PASSWORD_HASH_LOG_N: "s3cretpass" },
      { ...VALID, NODE_ENV: "s3cretpass" },
    ]) {
      try {
        loadSeedEnv(raw);
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        expect(String(error instanceof Error ? error.message : "")).not.toContain("s3cretpass");
        expect(JSON.stringify(error instanceof ConfigError ? error.problems : [])).not.toContain(
          "s3cretpass",
        );
        expect(JSON.stringify(error instanceof ConfigError ? error.problems : [])).not.toContain(
          "short",
        );
      }
    }
  });
});

describe("buildSeedAppConfig", () => {
  const env = loadSeedEnv({ ...VALID, PASSWORD_HASH_LOG_N: "10" });

  it("points the database slice at the direct URL and sets the hash cost", () => {
    const config = buildSeedAppConfig(env);
    expect(config.database.url).toBe(URL_LOCAL);
    expect(config.database.poolMax).toBe(2);
    expect(config.database.connectionTimeoutMs).toBe(30000);
    expect(config.passwordHash.logN).toBe(10);
    expect(config.nodeEnv).toBe("development");
  });

  it("does not carry the seed password", () => {
    expect(JSON.stringify(buildSeedAppConfig(env))).not.toContain(PASSWORD);
  });

  it("is frozen", () => {
    expect(Object.isFrozen(buildSeedAppConfig(env))).toBe(true);
  });
});
