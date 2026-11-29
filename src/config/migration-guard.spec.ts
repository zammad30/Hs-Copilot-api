import { MigrationGuardError, resolveMigrationTarget } from "./migration-guard.js";

const URL_LOCAL = "postgresql://user:s3cretpass@localhost:5433/hs";

describe("resolveMigrationTarget", () => {
  it("refuses to run when NODE_ENV is test", () => {
    expect(() =>
      resolveMigrationTarget({ NODE_ENV: "test", DATABASE_DIRECT_URL: URL_LOCAL }, true),
    ).toThrow(MigrationGuardError);
  });

  it("refuses a pooled host", () => {
    const raw = { DATABASE_DIRECT_URL: "postgresql://u:s3cretpass@ep-x-pooler.eu.neon.tech/db" };
    expect(() => resolveMigrationTarget(raw, true)).toThrow(/pooled/);
  });

  it("refuses when there are no migration files", () => {
    expect(() => resolveMigrationTarget({ DATABASE_DIRECT_URL: URL_LOCAL }, false)).toThrow(
      /db:generate/,
    );
  });

  it("refuses a missing URL", () => {
    expect(() => resolveMigrationTarget({}, true)).toThrow(/DATABASE_DIRECT_URL/);
  });

  it("refuses production without verify-full", () => {
    const raw = { NODE_ENV: "production", DATABASE_DIRECT_URL: URL_LOCAL };
    expect(() => resolveMigrationTarget(raw, true)).toThrow(/verify-full/);
  });

  it("returns the URL and a description without user or password", () => {
    const target = resolveMigrationTarget({ DATABASE_DIRECT_URL: URL_LOCAL }, true);
    expect(target.url).toBe(URL_LOCAL);
    expect(target.description).toBe("localhost:5433/hs (NODE_ENV=development)");
    expect(target.description).not.toContain("s3cretpass");
    expect(target.description).not.toContain("user");
  });

  it("uses the default port when the URL has none", () => {
    const target = resolveMigrationTarget(
      { DATABASE_DIRECT_URL: "postgresql://u:p@db.example.com/app" },
      true,
    );
    expect(target.description).toBe("db.example.com:5432/app (NODE_ENV=development)");
  });
});
