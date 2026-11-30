import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const JOURNAL_PATH = fileURLToPath(new URL("../drizzle/meta/_journal.json", import.meta.url));

function countJournalEntries(): number {
  const journal: unknown = JSON.parse(readFileSync(JOURNAL_PATH, "utf8"));
  if (
    typeof journal === "object" &&
    journal !== null &&
    "entries" in journal &&
    Array.isArray(journal.entries)
  ) {
    return journal.entries.length;
  }
  throw new Error("drizzle/meta/_journal.json has no entries list");
}

describe("identity schema after the migrations (e2e)", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase();
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  it("applies every migration from drizzle/ in the test database", async () => {
    const result = await database.pool.query<{ count: string }>(
      "SELECT count(*) AS count FROM drizzle.__drizzle_migrations",
    );
    expect(Number(result.rows[0]?.count)).toBe(countJournalEntries());
  });

  it("creates the workspaces and members tables", async () => {
    const result = await database.pool.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
    );
    const names = result.rows.map((row) => row.tablename);
    expect(names).toContain("workspaces");
    expect(names).toContain("members");
  });

  it("fills id, plan, destination and timestamps from database defaults", async () => {
    const result = await database.pool.query<{
      id: string;
      plan: string;
      default_jurisdiction: string;
      created_at: Date;
    }>("INSERT INTO workspaces (name) VALUES ('Default workspace') RETURNING *");
    const row = result.rows[0];
    expect(row?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(row?.plan).toBe("free");
    expect(row?.default_jurisdiction).toBe("US_HTS");
    expect(row?.created_at).toBeInstanceOf(Date);
  });
});
