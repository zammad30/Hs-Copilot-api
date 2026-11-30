import { ConfigError, loadEnv } from "./load-env.js";

const DB_URL = "postgresql://u:p@localhost:5432/db";
const PROD_DB_URL = "postgresql://u:p@ep-x-pooler.example.test/db?sslmode=verify-full";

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
    expect(
      loadEnv({
        NODE_ENV: "test",
        PORT: "4000",
        CORS_ORIGINS: "https://a.test",
        DATABASE_URL: DB_URL,
      }),
    ).toEqual({
      nodeEnv: "test",
      port: 4000,
      corsOrigins: ["https://a.test"],
      database: {
        url: DB_URL,
        poolMax: 5,
        connectionTimeoutMs: 10000,
        idleTimeoutMs: 10000,
      },
      passwordHash: { logN: 17 },
      trustProxyHops: 0,
    });
  });

  it("reads TRUST_PROXY_HOPS", () => {
    expect(loadEnv({ DATABASE_URL: DB_URL, TRUST_PROXY_HOPS: "2" }).trustProxyHops).toBe(2);
  });

  it("names the TRUST_PROXY_HOPS rule without echoing the value", () => {
    const error = catchConfigError({ DATABASE_URL: DB_URL, TRUST_PROXY_HOPS: "hops-secret-9" });
    expect(error.message).toContain("TRUST_PROXY_HOPS: must be an integer from 0 to 10");
    expect(error.message).not.toContain("hops-secret");
  });

  it("reads the password hash cost", () => {
    expect(loadEnv({ DATABASE_URL: DB_URL, PASSWORD_HASH_LOG_N: "12" }).passwordHash).toEqual({
      logN: 12,
    });
  });

  it("names the password hash cost rule without echoing the value", () => {
    const error = catchConfigError({ DATABASE_URL: DB_URL, PASSWORD_HASH_LOG_N: "cost-secret-9" });
    expect(error.message).toContain("PASSWORD_HASH_LOG_N: must be an integer from 10 to 18");
    expect(error.message).not.toContain("cost-secret");
  });

  it("names the production minimum of the password hash cost", () => {
    const error = catchConfigError({
      NODE_ENV: "production",
      CORS_ORIGINS: "https://a.test",
      DATABASE_URL: PROD_DB_URL,
      PASSWORD_HASH_LOG_N: "12",
    });
    expect(error.message).toContain("PASSWORD_HASH_LOG_N: must be at least 15 in production");
    expect(error.message).not.toContain("12");
  });

  it("reads the database pool settings", () => {
    const config = loadEnv({
      DATABASE_URL: DB_URL,
      DATABASE_POOL_MAX: "8",
      DATABASE_CONNECTION_TIMEOUT_MS: "20000",
      DATABASE_IDLE_TIMEOUT_MS: "30000",
    });
    expect(config.database).toEqual({
      url: DB_URL,
      poolMax: 8,
      connectionTimeoutMs: 20000,
      idleTimeoutMs: 30000,
    });
  });

  it("returns a frozen config with a frozen origin list and database slice", () => {
    const config = loadEnv({ CORS_ORIGINS: "https://a.test", DATABASE_URL: DB_URL });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.corsOrigins)).toBe(true);
    expect(Object.isFrozen(config.database)).toBe(true);
    expect(Object.isFrozen(config.passwordHash)).toBe(true);
  });

  it("throws one error that lists every failing variable and rule", () => {
    const error = catchConfigError({
      NODE_ENV: "staging",
      PORT: "abc",
      CORS_ORIGINS: "nope",
      DATABASE_URL: DB_URL,
    });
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

  it("names every failing database variable and rule", () => {
    const error = catchConfigError({
      DATABASE_POOL_MAX: "99",
      DATABASE_CONNECTION_TIMEOUT_MS: "5",
      DATABASE_IDLE_TIMEOUT_MS: "x",
    });
    expect(error.message).toContain("DATABASE_URL: is required");
    expect(error.message).toContain("DATABASE_POOL_MAX: must be an integer from 1 to 20");
    expect(error.message).toContain(
      "DATABASE_CONNECTION_TIMEOUT_MS: must be an integer from 1000 to 60000",
    );
    expect(error.message).toContain(
      "DATABASE_IDLE_TIMEOUT_MS: must be an integer from 1000 to 600000",
    );
  });

  it("never puts a value in the error", () => {
    const secretPort = "super-secret-123";
    const secretEnv = "hunter2staging";
    const secretOrigin = "https://secret-host.test/path?token=abc";
    const secretDatabase = "mysql://dbuser:s3cretpw@secret-db.test/app";
    const error = catchConfigError({
      NODE_ENV: secretEnv,
      PORT: secretPort,
      CORS_ORIGINS: `https://fine.test,${secretOrigin}`,
      DATABASE_URL: secretDatabase,
      DATABASE_POOL_MAX: "pool-secret-9",
    });
    const everything = `${error.message} ${JSON.stringify(error.problems)} ${error.stack ?? ""}`;
    const secrets = [
      secretPort,
      secretEnv,
      "secret-host",
      "token=abc",
      "hunter2",
      "s3cretpw",
      "secret-db",
      "dbuser",
      "pool-secret",
    ];
    for (const secret of secrets) {
      expect(everything).not.toContain(secret);
    }
    expect(error.cause).toBeUndefined();
  });

  it("names the production rules without values", () => {
    const error = catchConfigError({ NODE_ENV: "production", DATABASE_URL: PROD_DB_URL });
    expect(error.message).toContain("CORS_ORIGINS: is required in production");
  });

  it("requires sslmode=verify-full in production without echoing the URL", () => {
    const error = catchConfigError({
      NODE_ENV: "production",
      CORS_ORIGINS: "https://a.test",
      DATABASE_URL: "postgresql://u:topsecretpw@ep-x-pooler.example.test/db?sslmode=require",
    });
    expect(error.message).toContain("DATABASE_URL: must use sslmode=verify-full in production");
    expect(error.message).not.toContain("topsecretpw");
  });
});
