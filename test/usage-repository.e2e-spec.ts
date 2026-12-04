import { drizzle } from "drizzle-orm/node-postgres";
import { readDatabaseErrorCode } from "../src/common/errors/error-code.js";
import { parseWorkspaceId } from "../src/common/ids/workspace-id.js";
import { TransactionRunner } from "../src/database/transaction-runner.js";
import { periodKeyFor } from "../src/modules/workspaces/usage-period.js";
import { UsageRepository } from "../src/modules/workspaces/usage.repository.js";
import { FakeClock } from "./support/fake-clock.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const OTHER_ID = parseWorkspaceId("5d1c3a77-2b4e-4f60-8a19-9c7e0b6d4e33");

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("UsageRepository (real Postgres)", () => {
  let database: TestDatabase;
  let repository: UsageRepository;
  let runner: TransactionRunner;

  beforeAll(async () => {
    database = await createTestDatabase();
    repository = new UsageRepository(drizzle({ client: database.pool }));
    runner = new TransactionRunner(database.pool);
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    for (const id of [ID, OTHER_ID]) {
      await database.pool.query("INSERT INTO workspaces (id, name) VALUES ($1, $2)", [id, "W"]);
    }
  });

  afterEach(async () => {
    await database.reset();
  });

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  async function insertCounter(
    workspaceId: string,
    periodKey: string,
    classificationsUsed: number,
    batchUploadsUsed: number,
  ): Promise<void> {
    await database.pool.query(
      "INSERT INTO usage_counters (workspace_id, period_key, classifications_used, batch_uploads_used) VALUES ($1, $2, $3, $4)",
      [workspaceId, periodKey, classificationsUsed, batchUploadsUsed],
    );
  }

  describe("read", () => {
    it("reads zero when the workspace has no row", async () => {
      expect(await repository.read(ID, "lifetime")).toEqual({
        classificationsUsed: 0,
        batchUploadsUsed: 0,
      });
    });

    it("reads both counters of the row", async () => {
      await insertCounter(ID, "2026-06", 12, 3);
      expect(await repository.read(ID, "2026-06")).toEqual({
        classificationsUsed: 12,
        batchUploadsUsed: 3,
      });
    });

    it("scopes the read by workspace: a second workspace sees nothing", async () => {
      await insertCounter(ID, "lifetime", 5, 0);
      expect(await repository.read(OTHER_ID, "lifetime")).toEqual({
        classificationsUsed: 0,
        batchUploadsUsed: 0,
      });
      expect((await repository.read(ID, "lifetime")).classificationsUsed).toBe(5);
    });

    it("keeps two workspaces with the same period apart", async () => {
      await insertCounter(ID, "2026-06", 1, 1);
      await insertCounter(OTHER_ID, "2026-06", 9, 4);
      expect(await repository.read(ID, "2026-06")).toEqual({
        classificationsUsed: 1,
        batchUploadsUsed: 1,
      });
      expect(await repository.read(OTHER_ID, "2026-06")).toEqual({
        classificationsUsed: 9,
        batchUploadsUsed: 4,
      });
    });

    it("does not mix in the row of another period", async () => {
      await insertCounter(ID, "lifetime", 30, 7);
      await insertCounter(ID, "2026-05", 20, 5);
      await insertCounter(ID, "2026-06", 10, 2);

      expect(await repository.read(ID, "2026-06")).toEqual({
        classificationsUsed: 10,
        batchUploadsUsed: 2,
      });
      expect(await repository.read(ID, "2026-05")).toEqual({
        classificationsUsed: 20,
        batchUploadsUsed: 5,
      });
      expect(await repository.read(ID, "lifetime")).toEqual({
        classificationsUsed: 30,
        batchUploadsUsed: 7,
      });
      expect(await repository.read(ID, "2026-07")).toEqual({
        classificationsUsed: 0,
        batchUploadsUsed: 0,
      });
    });

    it("reads inside a transaction", async () => {
      await insertCounter(ID, "lifetime", 4, 0);
      const seen = await runner.run((tx) => repository.read(ID, "lifetime", tx));
      expect(seen).toEqual({ classificationsUsed: 4, batchUploadsUsed: 0 });
    });

    it("throws when the transaction has already ended", async () => {
      let ended: Parameters<typeof repository.read>[2];
      await runner.run((tx) => {
        ended = tx;
        return Promise.resolve();
      });
      await expect(repository.read(ID, "lifetime", ended)).rejects.toThrow("not active");
    });
  });

  describe("table rules", () => {
    it("accepts every key that the period helper produces", async () => {
      const clock = new FakeClock("2026-01-01T00:00:00.000Z");
      const keys = [periodKeyFor("lifetime", clock.now())];
      for (let month = 0; month < 12; month += 1) {
        clock.set(new Date(Date.UTC(2026, month, 15)));
        keys.push(periodKeyFor("month", clock.now()));
      }
      clock.set(new Date("2027-01-01T00:00:00.000Z"));
      keys.push(periodKeyFor("month", clock.now()));

      for (const key of keys) {
        await insertCounter(ID, key, 1, 0);
      }
      const result = await database.pool.query<{ total: string }>(
        "SELECT count(*) AS total FROM usage_counters WHERE workspace_id = $1",
        [ID],
      );
      expect(result.rows[0]?.total).toBe(String(keys.length));
      expect(keys).toContain("lifetime");
      expect(keys).toContain("2026-12");
      expect(keys).toContain("2027-01");
    });

    it.each([
      "",
      "Lifetime",
      "2026",
      "2026-1",
      "2026-00",
      "2026-13",
      "2026-06-01",
      "26-06",
      " 2026-06",
      "2026-06\n",
    ])("rejects the period key %j (23514)", async (key) => {
      const error = await errorOf(insertCounter(ID, key, 0, 0));
      expect(readDatabaseErrorCode(error)).toBe("23514");
    });

    it("rejects a negative counter (23514)", async () => {
      const classifications = await errorOf(insertCounter(ID, "lifetime", -1, 0));
      const uploads = await errorOf(insertCounter(ID, "2026-06", 0, -1));
      expect(readDatabaseErrorCode(classifications)).toBe("23514");
      expect(readDatabaseErrorCode(uploads)).toBe("23514");
    });

    it("defaults both counters to 0", async () => {
      await database.pool.query(
        "INSERT INTO usage_counters (workspace_id, period_key) VALUES ($1, 'lifetime')",
        [ID],
      );
      expect(await repository.read(ID, "lifetime")).toEqual({
        classificationsUsed: 0,
        batchUploadsUsed: 0,
      });
    });

    it("rejects a second row for one workspace and period (23505)", async () => {
      await insertCounter(ID, "2026-06", 1, 0);
      const error = await errorOf(insertCounter(ID, "2026-06", 2, 0));
      expect(readDatabaseErrorCode(error)).toBe("23505");
    });

    it("rejects a row for an unknown workspace (23503)", async () => {
      const error = await errorOf(
        insertCounter("9b8d1e44-3c7a-4f12-a6d0-2e5f8c1b7a90", "lifetime", 0, 0),
      );
      expect(readDatabaseErrorCode(error)).toBe("23503");
    });

    it("deletes the rows with the workspace", async () => {
      await insertCounter(ID, "lifetime", 5, 0);
      await insertCounter(ID, "2026-06", 5, 1);
      await insertCounter(OTHER_ID, "lifetime", 2, 0);

      await database.pool.query("DELETE FROM workspaces WHERE id = $1", [ID]);

      const result = await database.pool.query<{ workspace_id: string }>(
        "SELECT workspace_id FROM usage_counters",
      );
      expect(result.rows).toEqual([{ workspace_id: OTHER_ID }]);
    });
  });
});
