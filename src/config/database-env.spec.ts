import { ConfigError } from "./load-env.js";
import { loadDatabaseEnv } from "./database-env.js";

const URL_OK = "postgresql://user:s3cretpass@localhost:5433/hs";

function messageOf(raw: NodeJS.ProcessEnv): string {
  try {
    loadDatabaseEnv(raw);
  } catch (error) {
    if (error instanceof ConfigError) {
      return error.message;
    }
    throw error;
  }
  return "";
}

describe("loadDatabaseEnv", () => {
  it("accepts a valid URL and defaults NODE_ENV to development", () => {
    expect(loadDatabaseEnv({ DATABASE_DIRECT_URL: URL_OK })).toEqual({
      nodeEnv: "development",
      directUrl: URL_OK,
    });
  });

  it("fails when the variable is missing or empty", () => {
    expect(messageOf({})).toContain("DATABASE_DIRECT_URL: is required");
    expect(messageOf({ DATABASE_DIRECT_URL: "" })).toContain("DATABASE_DIRECT_URL: is required");
  });

  it("fails for a non-postgres URL without echoing it", () => {
    const message = messageOf({ DATABASE_DIRECT_URL: "mysql://user:s3cretpass@host/db" });
    expect(message).toContain("DATABASE_DIRECT_URL");
    expect(message).not.toContain("s3cretpass");
  });

  it("fails for an unknown NODE_ENV", () => {
    expect(messageOf({ DATABASE_DIRECT_URL: URL_OK, NODE_ENV: "staging" })).toContain("NODE_ENV");
  });

  it("requires sslmode=verify-full in production", () => {
    const message = messageOf({ DATABASE_DIRECT_URL: URL_OK, NODE_ENV: "production" });
    expect(message).toContain("verify-full");
    expect(message).not.toContain("s3cretpass");
    expect(
      loadDatabaseEnv({
        DATABASE_DIRECT_URL: `${URL_OK}?sslmode=verify-full`,
        NODE_ENV: "production",
      }).nodeEnv,
    ).toBe("production");
  });
});
