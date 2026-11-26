import { ConfigError, loadEnv } from "./load-env.js";

function catchConfigError(raw: NodeJS.ProcessEnv): ConfigError {
  try {
    loadEnv(raw);
  } catch (error) {
    if (error instanceof ConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error("loadEnv did not throw");
}

describe("loadEnv", () => {
  it("returns a typed config", () => {
    expect(loadEnv({ NODE_ENV: "test", PORT: "4000", CORS_ORIGINS: "https://a.test" })).toEqual({
      nodeEnv: "test",
      port: 4000,
      corsOrigins: ["https://a.test"],
    });
  });

  it("returns a frozen config with a frozen origin list", () => {
    const config = loadEnv({ CORS_ORIGINS: "https://a.test" });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.corsOrigins)).toBe(true);
  });

  it("throws one error that lists every failing variable and rule", () => {
    const error = catchConfigError({ NODE_ENV: "staging", PORT: "abc", CORS_ORIGINS: "nope" });
    expect(error.message).toContain("Invalid environment configuration:");
    expect(error.message).toContain("NODE_ENV: must be one of development, test, production");
    expect(error.message).toContain("PORT: must be an integer from 1 to 65535");
    expect(error.message).toContain("CORS_ORIGINS: entry 1 must be");
    expect(error.problems.map((problem) => problem.variable)).toEqual([
      "NODE_ENV",
      "PORT",
      "CORS_ORIGINS",
    ]);
  });

  it("never puts a value in the error", () => {
    const secretPort = "super-secret-123";
    const secretEnv = "hunter2staging";
    const secretOrigin = "https://secret-host.test/path?token=abc";
    const error = catchConfigError({
      NODE_ENV: secretEnv,
      PORT: secretPort,
      CORS_ORIGINS: `https://fine.test,${secretOrigin}`,
    });
    const everything = `${error.message} ${JSON.stringify(error.problems)} ${error.stack ?? ""}`;
    for (const secret of [secretPort, secretEnv, "secret-host", "token=abc", "hunter2"]) {
      expect(everything).not.toContain(secret);
    }
    expect(error.cause).toBeUndefined();
  });

  it("names the production rule without values", () => {
    const error = catchConfigError({ NODE_ENV: "production" });
    expect(error.message).toContain("CORS_ORIGINS: is required in production");
  });
});
