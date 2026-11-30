import { drizzle } from "drizzle-orm/node-postgres";
import { readDatabaseErrorCode } from "../src/common/errors/error-code.js";
import { IdGenerator } from "../src/common/ids/id-generator.js";
import { TransactionRunner } from "../src/database/transaction-runner.js";
import type { Transaction } from "../src/database/transaction.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";
import { TransactionProbeRepository } from "./support/transaction-probe.repository.js";

const ids = new IdGenerator();

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("TransactionRunner (real Postgres)", () => {
  let testDb: TestDatabase;
  let repository: TransactionProbeRepository;
  let runner: TransactionRunner;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    repository = new TransactionProbeRepository(drizzle({ client: testDb.pool }));
    runner = new TransactionRunner(testDb.pool);
  }, DATABASE_TEST_TIMEOUT_MS);

  afterEach(async () => {
    await testDb.reset();
  });

  afterAll(async () => {
    await testDb.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  // Every connection must be back in the pool and nobody may be waiting.
  function expectPoolIdle(): void {
    expect(testDb.pool.waitingCount).toBe(0);
    expect(testDb.pool.idleCount).toBe(testDb.pool.totalCount);
  }

  it("commits when the work succeeds and returns its value", async () => {
    const id = ids.newId();
    const result = await runner.run(async (tx) => {
      await repository.insertWorkspace(id, "Committed", tx);
      return "value";
    });
    expect(result).toBe("value");
    expect(await repository.countWorkspaces()).toBe(1);
    expectPoolIdle();
  });

  it("rolls back when the work throws and rethrows the same error", async () => {
    const failure = new Error("work failed");
    const error = await errorOf(
      runner.run(async (tx) => {
        await repository.insertWorkspace(ids.newId(), "Rolled back", tx);
        throw failure;
      }),
    );
    expect(error).toBe(failure);
    expect(await repository.countWorkspaces()).toBe(0);
    expectPoolIdle();
  });

  it("hides uncommitted rows from other connections and shows them inside", async () => {
    await runner.run(async (tx) => {
      await repository.insertWorkspace(ids.newId(), "Inside", tx);
      expect(await repository.countWorkspaces(tx)).toBe(1);
      expect(await repository.countWorkspaces()).toBe(0);
    });
    expect(await repository.countWorkspaces()).toBe(1);
  });

  it("undoes every statement of a failed run, not only the last one", async () => {
    const id = ids.newId();
    await errorOf(
      runner.run(async (tx) => {
        await repository.insertWorkspace(id, "First", tx);
        await repository.insertWorkspace(id, "Duplicate id", tx);
      }),
    );
    expect(await repository.countWorkspaces()).toBe(0);
  });

  it("keeps the database error code (one level down, in the cause) for the service to map", async () => {
    const id = ids.newId();
    const error = await errorOf(
      runner.run(async (tx) => {
        await repository.insertWorkspace(id, "First", tx);
        await repository.insertWorkspace(id, "Duplicate id", tx);
      }),
    );
    expect(readDatabaseErrorCode(error)).toBe("23505");
    expectPoolIdle();
  });

  it("releases the connection after a statement error aborted the transaction", async () => {
    for (let round = 0; round < 3; round += 1) {
      await errorOf(
        runner.run(async (tx) => {
          const id = ids.newId();
          await repository.insertWorkspace(id, "A", tx);
          await repository.insertWorkspace(id, "B", tx);
        }),
      );
    }
    expectPoolIdle();
    expect(testDb.pool.totalCount).toBeLessThanOrEqual(2);
  });

  it("serves more concurrent runs than the pool has connections", async () => {
    await Promise.all(
      [1, 2, 3, 4].map((number) =>
        runner.run(async (tx) => {
          await repository.insertWorkspace(ids.newId(), `Parallel ${number}`, tx);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }),
      ),
    );
    expect(await repository.countWorkspaces()).toBe(4);
    expectPoolIdle();
  });

  it("does not mix up concurrent runs when one of them fails", async () => {
    const results = await Promise.allSettled([
      runner.run(async (tx) => {
        await repository.insertWorkspace(ids.newId(), "Good", tx);
      }),
      runner.run(async (tx) => {
        await repository.insertWorkspace(ids.newId(), "Bad", tx);
        throw new Error("fails");
      }),
    ]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(await repository.countWorkspaces()).toBe(1);
    expectPoolIdle();
  });

  it("rejects the use of a transaction after its run ended", async () => {
    let leaked: Transaction | undefined;
    await runner.run((tx) => {
      leaked = tx;
      return Promise.resolve();
    });
    await expect(repository.countWorkspaces(leaked)).rejects.toThrow("not active");
  });

  describe("nested run", () => {
    it("throws, rolls back the outer work and frees the connection", async () => {
      const error = await errorOf(
        runner.run(async (tx) => {
          await repository.insertWorkspace(ids.newId(), "Outer", tx);
          await runner.run(() => Promise.resolve());
        }),
      );
      expect(error).toBeInstanceOf(Error);
      expect(String((error as Error).message)).toContain("Nested transaction");
      expect(await repository.countWorkspaces()).toBe(0);
      expectPoolIdle();
    });

    it("also throws when the inner call starts later in the same run", async () => {
      const error = await errorOf(
        runner.run(async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          await runner.run(() => Promise.resolve());
        }),
      );
      expect(String((error as Error).message)).toContain("Nested transaction");
      expectPoolIdle();
    });

    it("does not affect a run that starts after the first ended", async () => {
      await runner.run(() => Promise.resolve());
      await expect(runner.run(() => Promise.resolve("ok"))).resolves.toBe("ok");
    });
  });
});
