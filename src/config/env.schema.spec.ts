import { envSchema } from "./env.schema.js";

const DB_URL = "postgresql://u:p@localhost:5432/db";
const PROD_DB_URL = "postgresql://u:p@ep-x-pooler.example.test/db?sslmode=verify-full";
const DB = { DATABASE_URL: DB_URL };

function parse(env: Record<string, string>) {
  return envSchema.safeParse(env);
}

function failedVariables(env: Record<string, string>): string[] {
  const result = parse(env);
  if (result.success) {
    return [];
  }
  return result.error.issues.map((issue) => String(issue.path[0]));
}

describe("envSchema defaults", () => {
  it("uses development, 3000, no origins and the database defaults when only the URL is set", () => {
    expect(parse({ ...DB })).toMatchObject({
      success: true,
      data: {
        nodeEnv: "development",
        port: 3000,
        corsOrigins: [],
        database: { url: DB_URL, poolMax: 5, connectionTimeoutMs: 10000, idleTimeoutMs: 10000 },
        passwordHash: { logN: 17 },
        trustProxyHops: 0,
      },
    });
  });

  it("treats empty strings as unset", () => {
    expect(
      parse({
        NODE_ENV: "",
        PORT: "",
        CORS_ORIGINS: "",
        DATABASE_POOL_MAX: "",
        DATABASE_CONNECTION_TIMEOUT_MS: "",
        DATABASE_IDLE_TIMEOUT_MS: "",
        PASSWORD_HASH_LOG_N: "",
        TRUST_PROXY_HOPS: "",
        ...DB,
      }),
    ).toMatchObject({
      success: true,
      data: {
        nodeEnv: "development",
        port: 3000,
        corsOrigins: [],
        database: { poolMax: 5, connectionTimeoutMs: 10000, idleTimeoutMs: 10000 },
        passwordHash: { logN: 17 },
        trustProxyHops: 0,
      },
    });
  });

  it("ignores variables it does not know", () => {
    expect(parse({ PATH: "x", SOMETHING_ELSE: "y", ...DB }).success).toBe(true);
  });
});

describe("NODE_ENV", () => {
  it.each(["development", "test", "production"])("accepts %s", (value) => {
    const env: Record<string, string> = { NODE_ENV: value, ...DB };
    if (value === "production") {
      env.CORS_ORIGINS = "https://a.test";
      env.DATABASE_URL = PROD_DB_URL;
    }
    expect(parse(env).success).toBe(true);
  });

  it.each(["staging", "Production", "prod"])("rejects %s", (value) => {
    expect(failedVariables({ NODE_ENV: value, ...DB })).toEqual(["NODE_ENV"]);
  });
});

describe("PORT", () => {
  it.each([
    ["1", 1],
    ["3000", 3000],
    ["65535", 65535],
  ])("accepts %s", (value, expected) => {
    expect(parse({ PORT: value, ...DB })).toMatchObject({
      success: true,
      data: { port: expected },
    });
  });

  it.each(["0", "65536", "80.5", "-1", "abc", "3000abc", " 3000", "1e3", "99999999999999999999"])(
    "rejects %s",
    (value) => {
      expect(failedVariables({ PORT: value, ...DB })).toEqual(["PORT"]);
    },
  );
});

describe("CORS_ORIGINS", () => {
  it("accepts one origin", () => {
    expect(parse({ CORS_ORIGINS: "http://localhost:5173", ...DB })).toMatchObject({
      success: true,
      data: { corsOrigins: ["http://localhost:5173"] },
    });
  });

  it("accepts several origins with spaces, and removes duplicates", () => {
    expect(
      parse({ CORS_ORIGINS: " https://a.test , https://b.test,https://a.test,", ...DB }),
    ).toMatchObject({
      success: true,
      data: { corsOrigins: ["https://a.test", "https://b.test"] },
    });
  });

  it.each([
    "https://a.test/",
    "https://a.test/app",
    "https://a.test?x=1",
    "https://user:pw@a.test",
    "https://A.test",
    "https://a.test:443",
    "*",
    "ftp://a.test",
    "a.test",
    "not a url",
  ])("rejects %s", (value) => {
    expect(failedVariables({ CORS_ORIGINS: value, ...DB })).toEqual(["CORS_ORIGINS"]);
  });

  it("reports the position of each bad entry", () => {
    const result = parse({ CORS_ORIGINS: "https://a.test,nope,https://b.test,also-nope", ...DB });
    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }
    expect(result.error.issues.map((issue) => issue.message)).toEqual([
      expect.stringContaining("entry 2"),
      expect.stringContaining("entry 4"),
    ]);
  });
});

describe("DATABASE_URL", () => {
  it("is required", () => {
    expect(failedVariables({})).toEqual(["DATABASE_URL"]);
  });

  it.each([
    "postgres://u:p@localhost/db",
    "postgresql://u:p@localhost:5433/db",
    "postgresql://u:p@ep-x-pooler.example.test/db?sslmode=verify-full",
  ])("accepts %s", (value) => {
    expect(parse({ DATABASE_URL: value }).success).toBe(true);
  });

  it.each([
    "mysql://u:p@localhost/db",
    "http://localhost/db",
    "localhost:5432/db",
    "not a url",
    "postgresql://",
    `postgresql://u:p@localhost/${"a".repeat(2100)}`,
  ])("rejects %s", (value) => {
    expect(failedVariables({ DATABASE_URL: value })).toEqual(["DATABASE_URL"]);
  });
});

describe("database pool settings", () => {
  it.each([
    ["DATABASE_POOL_MAX", ["1", "20"], ["0", "21", "x", "2.5", "-1"]],
    ["DATABASE_CONNECTION_TIMEOUT_MS", ["1000", "60000"], ["999", "60001", "x"]],
    ["DATABASE_IDLE_TIMEOUT_MS", ["1000", "600000"], ["999", "600001", "x"]],
  ])("%s accepts its range and rejects values outside it", (name, accepted, rejected) => {
    for (const value of accepted ?? []) {
      expect(parse({ ...DB, [String(name)]: value }).success).toBe(true);
    }
    for (const value of rejected ?? []) {
      expect(failedVariables({ ...DB, [String(name)]: value })).toEqual([name]);
    }
  });
});

describe("PASSWORD_HASH_LOG_N", () => {
  it.each(["10", "15", "17", "18"])("accepts %s", (value) => {
    expect(parse({ ...DB, PASSWORD_HASH_LOG_N: value })).toMatchObject({
      success: true,
      data: { passwordHash: { logN: Number(value) } },
    });
  });

  it.each(["9", "19", "0", "-1", "x", "17.5", " 17", "1e1"])("rejects %s", (value) => {
    expect(failedVariables({ ...DB, PASSWORD_HASH_LOG_N: value })).toEqual(["PASSWORD_HASH_LOG_N"]);
  });

  it.each(["10", "14"])("rejects %s in production", (value) => {
    expect(
      failedVariables({
        NODE_ENV: "production",
        CORS_ORIGINS: "https://a.test",
        DATABASE_URL: PROD_DB_URL,
        PASSWORD_HASH_LOG_N: value,
      }),
    ).toEqual(["PASSWORD_HASH_LOG_N"]);
  });

  it.each(["15", "17", "18"])("accepts %s in production", (value) => {
    expect(
      parse({
        NODE_ENV: "production",
        CORS_ORIGINS: "https://a.test",
        DATABASE_URL: PROD_DB_URL,
        PASSWORD_HASH_LOG_N: value,
      }).success,
    ).toBe(true);
  });
});

describe("TRUST_PROXY_HOPS", () => {
  it.each(["0", "1", "10"])("accepts %s", (value) => {
    expect(parse({ ...DB, TRUST_PROXY_HOPS: value })).toMatchObject({
      success: true,
      data: { trustProxyHops: Number(value) },
    });
  });

  it.each(["-1", "11", "1.5", "x", " 1", "1e1", "99999999999999999999"])("rejects %s", (value) => {
    expect(failedVariables({ ...DB, TRUST_PROXY_HOPS: value })).toEqual(["TRUST_PROXY_HOPS"]);
  });
});

describe("production rules", () => {
  it("requires at least one origin", () => {
    expect(failedVariables({ NODE_ENV: "production", DATABASE_URL: PROD_DB_URL })).toEqual([
      "CORS_ORIGINS",
    ]);
  });

  it("requires https", () => {
    expect(
      failedVariables({
        NODE_ENV: "production",
        CORS_ORIGINS: "http://a.test",
        DATABASE_URL: PROD_DB_URL,
      }),
    ).toEqual(["CORS_ORIGINS"]);
  });

  it("accepts https origins", () => {
    expect(
      parse({
        NODE_ENV: "production",
        PORT: "10000",
        CORS_ORIGINS: "https://a.test",
        DATABASE_URL: PROD_DB_URL,
      }).success,
    ).toBe(true);
  });

  it.each([
    "postgresql://u:p@host.test/db",
    "postgresql://u:p@host.test/db?sslmode=require",
    "postgresql://u:p@host.test/db?sslmode=prefer",
    "postgresql://u:p@host.test/db?sslmode=verify-ca",
    "postgresql://u:p@host.test/db?sslmode=disable",
  ])("requires sslmode=verify-full on the database URL (%s)", (value) => {
    expect(
      failedVariables({
        NODE_ENV: "production",
        CORS_ORIGINS: "https://a.test",
        DATABASE_URL: value,
      }),
    ).toEqual(["DATABASE_URL"]);
  });

  it("allows http, no origins and no sslmode outside production", () => {
    expect(
      parse({ NODE_ENV: "development", CORS_ORIGINS: "http://localhost:5173", ...DB }).success,
    ).toBe(true);
    expect(parse({ NODE_ENV: "test", ...DB }).success).toBe(true);
  });
});
