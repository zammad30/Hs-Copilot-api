import { ConfigError } from "./load-env.js";
import { DEFAULT_TEST_DATABASE_URL, loadTestDatabaseUrl } from "./test-database-env.js";

function messageOf(url: string): string {
  try {
    loadTestDatabaseUrl({ TEST_DATABASE_URL: url });
  } catch (error) {
    if (error instanceof ConfigError) {
      return error.message;
    }
    throw error;
  }
  return "";
}

describe("loadTestDatabaseUrl", () => {
  it("uses the local Docker default when the variable is unset or empty", () => {
    expect(loadTestDatabaseUrl({})).toBe(DEFAULT_TEST_DATABASE_URL);
    expect(loadTestDatabaseUrl({ TEST_DATABASE_URL: "" })).toBe(DEFAULT_TEST_DATABASE_URL);
  });

  it("accepts localhost, 127.0.0.1 and ::1", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      const url = `postgresql://u:p@${host}:5433/hs_test`;
      expect(loadTestDatabaseUrl({ TEST_DATABASE_URL: url })).toBe(url);
    }
  });

  it("refuses any other host", () => {
    expect(messageOf("postgresql://u:s3cretpass@db.example.com/hs_test")).toContain("host must be");
    expect(messageOf("postgresql://u:s3cretpass@10.0.0.5/hs_test")).toContain("host must be");
  });

  it("refuses anything that mentions neon", () => {
    expect(messageOf("postgresql://u:p@ep-x.neon.tech/hs_test")).toContain("Neon");
    expect(messageOf("postgresql://u:p@localhost/hs_test?application_name=NEON")).toContain("Neon");
  });

  it("refuses a database name without test", () => {
    expect(messageOf("postgresql://u:p@localhost:5433/hs_copilot_dev")).toContain("must contain");
  });

  it("refuses a value that is not a postgres URL", () => {
    expect(messageOf("mysql://u:p@localhost/hs_test")).toContain("connection URL");
    expect(messageOf("not a url")).toContain("connection URL");
  });

  it("never puts the URL or the password in a message", () => {
    const message = messageOf("postgresql://user:s3cretpass@db.example.com/prod");
    expect(message).toContain("TEST_DATABASE_URL");
    expect(message).not.toContain("s3cretpass");
    expect(message).not.toContain("db.example.com");
  });
});
