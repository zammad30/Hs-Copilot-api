import { PLAN_IDS } from "../src/common/plans/plan-id.js";
import { PlanCatalog } from "../src/modules/plans/plan-catalog.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

// The plan ids in code must equal the values the migrated database accepts.
describe("plan ids and the workspaces.plan constraint (e2e)", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase();
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  function quoted(text: string): string[] {
    return [...text.matchAll(/'([^']*)'/g)].map((match) => match[1] ?? "");
  }

  it("has the same ids in the CHECK as in the code and in the catalog", async () => {
    const result = await database.pool.query<{ definition: string }>(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conname = 'workspaces_plan_valid'
          and conrelid = 'public.workspaces'::regclass`,
    );
    expect(result.rows).toHaveLength(1);
    const values = quoted(result.rows[0]?.definition ?? "");

    expect(values.length).toBeGreaterThan(0);
    expect([...values].sort()).toEqual([...PLAN_IDS].sort());
    expect([...values].sort()).toEqual(
      new PlanCatalog()
        .list()
        .map((plan) => plan.id)
        .sort(),
    );
  });

  it("defaults a new workspace to the first plan, free", async () => {
    const result = await database.pool.query<{ column_default: string }>(
      `select column_default from information_schema.columns
        where table_schema = 'public' and table_name = 'workspaces' and column_name = 'plan'`,
    );
    expect(quoted(result.rows[0]?.column_default ?? "")).toEqual(["free"]);
    expect(PLAN_IDS[0]).toBe("free");
  });
});
