import { envSchema } from "./env.schema.js";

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
  it("uses development, 3000 and no origins when nothing is set", () => {
    expect(parse({})).toMatchObject({
      success: true,
      data: { nodeEnv: "development", port: 3000, corsOrigins: [] },
    });
  });

  it("treats empty strings as unset", () => {
    expect(parse({ NODE_ENV: "", PORT: "", CORS_ORIGINS: "" })).toMatchObject({
      success: true,
      data: { nodeEnv: "development", port: 3000, corsOrigins: [] },
    });
  });

  it("ignores variables it does not know", () => {
    expect(parse({ PATH: "x", SOMETHING_ELSE: "y" }).success).toBe(true);
  });
});

describe("NODE_ENV", () => {
  it.each(["development", "test", "production"])("accepts %s", (value) => {
    const env: Record<string, string> = { NODE_ENV: value };
    if (value === "production") {
      env.CORS_ORIGINS = "https://a.test";
    }
    expect(parse(env).success).toBe(true);
  });

  it.each(["staging", "Production", "prod"])("rejects %s", (value) => {
    expect(failedVariables({ NODE_ENV: value })).toEqual(["NODE_ENV"]);
  });
});

describe("PORT", () => {
  it.each([
    ["1", 1],
    ["3000", 3000],
    ["65535", 65535],
  ])("accepts %s", (value, expected) => {
    expect(parse({ PORT: value })).toMatchObject({ success: true, data: { port: expected } });
  });

  it.each(["0", "65536", "80.5", "-1", "abc", "3000abc", " 3000", "1e3", "99999999999999999999"])(
    "rejects %s",
    (value) => {
      expect(failedVariables({ PORT: value })).toEqual(["PORT"]);
    },
  );
});

describe("CORS_ORIGINS", () => {
  it("accepts one origin", () => {
    expect(parse({ CORS_ORIGINS: "http://localhost:5173" })).toMatchObject({
      success: true,
      data: { corsOrigins: ["http://localhost:5173"] },
    });
  });

  it("accepts several origins with spaces, and removes duplicates", () => {
    expect(
      parse({ CORS_ORIGINS: " https://a.test , https://b.test,https://a.test," }),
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
    expect(failedVariables({ CORS_ORIGINS: value })).toEqual(["CORS_ORIGINS"]);
  });

  it("reports the position of each bad entry", () => {
    const result = parse({ CORS_ORIGINS: "https://a.test,nope,https://b.test,also-nope" });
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

describe("production rules", () => {
  it("requires at least one origin", () => {
    expect(failedVariables({ NODE_ENV: "production" })).toEqual(["CORS_ORIGINS"]);
  });

  it("requires https", () => {
    expect(failedVariables({ NODE_ENV: "production", CORS_ORIGINS: "http://a.test" })).toEqual([
      "CORS_ORIGINS",
    ]);
  });

  it("accepts https origins", () => {
    expect(
      parse({ NODE_ENV: "production", PORT: "10000", CORS_ORIGINS: "https://a.test" }).success,
    ).toBe(true);
  });

  it("allows http and no origins outside production", () => {
    expect(parse({ NODE_ENV: "development", CORS_ORIGINS: "http://localhost:5173" }).success).toBe(
      true,
    );
    expect(parse({ NODE_ENV: "test" }).success).toBe(true);
  });
});
