import {
  databaseNameOf,
  describeDatabaseTarget,
  isPooledHost,
  isTestEnv,
} from "./database-target.js";

describe("database target helpers", () => {
  it("recognises NODE_ENV=test only", () => {
    expect(isTestEnv({ NODE_ENV: "test" })).toBe(true);
    expect(isTestEnv({ NODE_ENV: "development" })).toBe(false);
    expect(isTestEnv({})).toBe(false);
  });

  it("recognises a pooled host by its name", () => {
    expect(isPooledHost(new URL("postgresql://u:p@ep-x-pooler.eu.neon.tech/db"))).toBe(true);
    expect(isPooledHost(new URL("postgresql://u:p@ep-x.eu.neon.tech/db"))).toBe(false);
  });

  it("reads the database name and decodes it", () => {
    expect(databaseNameOf(new URL("postgresql://u:p@h/my%20db"))).toBe("my db");
  });

  it("describes host, port, database and NODE_ENV without user or password", () => {
    const url = new URL("postgresql://user:s3cretpass@localhost:5433/hs");
    const text = describeDatabaseTarget(url, "development");
    expect(text).toBe("localhost:5433/hs (NODE_ENV=development)");
    expect(text).not.toContain("s3cretpass");
    expect(text).not.toContain("user");
  });

  it("uses the default port when the URL has none", () => {
    expect(describeDatabaseTarget(new URL("postgresql://u:p@host.example/db"), "production")).toBe(
      "host.example:5432/db (NODE_ENV=production)",
    );
  });
});
