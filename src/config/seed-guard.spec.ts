import { ConfigError } from "./load-env.js";
import { SEED_REFUSAL_MESSAGES, SeedGuardError, resolveSeedTarget } from "./seed-guard.js";

const PASSWORD = "Demo-Passw0rd!";
const URL_LOCAL = "postgresql://user:s3cretpass@localhost:5433/hs_copilot_dev";

function raw(url: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { DATABASE_DIRECT_URL: url, SEED_PASSWORD: PASSWORD, ...extra };
}

function reasonOf(env: NodeJS.ProcessEnv): string | undefined {
  try {
    resolveSeedTarget(env);
  } catch (error) {
    return error instanceof SeedGuardError ? error.reason : "other";
  }
  return undefined;
}

describe("resolveSeedTarget", () => {
  it("refuses to run when NODE_ENV is test", () => {
    expect(reasonOf(raw(URL_LOCAL, { NODE_ENV: "test" }))).toBe("test_env");
  });

  it("refuses NODE_ENV test before it looks at anything else", () => {
    expect(reasonOf({ NODE_ENV: "test" })).toBe("test_env");
  });

  it("refuses a pooled host", () => {
    expect(reasonOf(raw("postgresql://u:s3cretpass@ep-x-pooler.eu.neon.tech/demo"))).toBe(
      "pooled_host",
    );
  });

  it.each([
    "hs_copilot_test",
    "hs_copilot_test_abc123",
    "TEST",
    "Test_db",
    "my-test-db",
    "latest",
    "contest",
  ])("refuses a database named %s", (name) => {
    expect(reasonOf(raw(`postgresql://u:s3cretpass@localhost:5433/${name}`))).toBe("test_database");
  });

  it("accepts the local development database and a Neon style name", () => {
    expect(reasonOf(raw(URL_LOCAL))).toBeUndefined();
    expect(reasonOf(raw("postgresql://u:s3cretpass@ep-x.eu.neon.tech/neondb"))).toBeUndefined();
  });

  it("throws a ConfigError for a missing password, naming the variable only", () => {
    expect(() => resolveSeedTarget({ DATABASE_DIRECT_URL: URL_LOCAL })).toThrow(ConfigError);
    expect(() => resolveSeedTarget({ DATABASE_DIRECT_URL: URL_LOCAL })).toThrow(/SEED_PASSWORD/);
  });

  it("returns the env and a description without user or password", () => {
    const target = resolveSeedTarget(raw(URL_LOCAL, { PASSWORD_HASH_LOG_N: "10" }));
    expect(target.description).toBe("localhost:5433/hs_copilot_dev (NODE_ENV=development)");
    expect(target.description).not.toContain("s3cretpass");
    expect(target.description).not.toContain("user");
    expect(target.description).not.toContain(PASSWORD);
    expect(target.env.password).toBe(PASSWORD);
    expect(target.env.passwordHashLogN).toBe(10);
  });

  it("uses fixed refusal texts with no value in them", () => {
    for (const message of Object.values(SEED_REFUSAL_MESSAGES)) {
      expect(message).not.toContain("s3cretpass");
      expect(message).not.toContain(PASSWORD);
      expect(message).not.toContain("postgresql");
    }
  });

  it("carries a fixed message on the error, equal to the table", () => {
    try {
      resolveSeedTarget(raw(URL_LOCAL, { NODE_ENV: "test" }));
    } catch (error) {
      expect(error).toBeInstanceOf(SeedGuardError);
      expect(error instanceof Error ? error.message : "").toBe(SEED_REFUSAL_MESSAGES.test_env);
      return;
    }
    throw new Error("expected a refusal");
  });
});
