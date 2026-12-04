import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { parseWorkspaceId } from "../src/common/ids/workspace-id.js";
import { TransactionRunner } from "../src/database/transaction-runner.js";
import { PlanCatalog } from "../src/modules/plans/plan-catalog.js";
import { UsageRepository } from "../src/modules/workspaces/usage.repository.js";
import { WorkspaceRepository } from "../src/modules/workspaces/workspaces.repository.js";
import { UsageService } from "../src/modules/workspaces/usage.service.js";
import { FakeClock } from "./support/fake-clock.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const START = "2026-03-01T12:00:00.000Z";

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("UsageService.consumeClassifications (real Postgres)", () => {
  let database: TestDatabase;
  // The lock holder and the polling use their own pool.
  let control: Pool;
  let service: UsageService;
  let runner: TransactionRunner;
  let clock: FakeClock;
  let workspaceId: ReturnType<typeof parseWorkspaceId>;

  beforeAll(async () => {
    database = await createTestDatabase();
    control = new Pool({ connectionString: database.url, max: 4 });
    clock = new FakeClock(START);
    const db = drizzle({ client: database.pool });
    service = new UsageService(
      new WorkspaceRepository(db),
      new UsageRepository(db),
      new PlanCatalog(),
    );
    runner = new TransactionRunner(database.pool);
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await control.end();
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await database.reset();
    clock.set(new Date(START));
    workspaceId = parseWorkspaceId(randomUUID());
    await database.pool.query("INSERT INTO workspaces (id, name, plan) VALUES ($1, 'W', 'free')", [
      workspaceId,
    ]);
  });

  async function setPlan(plan: string): Promise<void> {
    await database.pool.query("UPDATE workspaces SET plan = $1 WHERE id = $2", [plan, workspaceId]);
  }

  async function setCounter(periodKey: string, used: number): Promise<void> {
    await database.pool.query(
      `INSERT INTO usage_counters (workspace_id, period_key, classifications_used) VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, period_key) DO UPDATE SET classifications_used = $3`,
      [workspaceId, periodKey, used],
    );
  }

  async function counters(): Promise<Record<string, number>> {
    const result = await database.pool.query<{ period_key: string; classifications_used: number }>(
      "SELECT period_key, classifications_used FROM usage_counters WHERE workspace_id = $1",
      [workspaceId],
    );
    return Object.fromEntries(result.rows.map((row) => [row.period_key, row.classifications_used]));
  }

  function consume(amount = 1): Promise<void> {
    return runner.run((tx) => service.consumeClassifications(workspaceId, amount, clock.now(), tx));
  }

  describe("one request at a time", () => {
    it("counts every creation in the lifetime row and in the month row, and refuses the sixth on free", async () => {
      for (let index = 0; index < 5; index += 1) {
        await consume();
      }
      expect(await counters()).toEqual({ lifetime: 5, "2026-03": 5 });

      const error = await errorOf(consume());

      expect(error).toMatchObject({
        status: 403,
        code: "plan_limit_reached",
        details: { reason: "classifications", limit: 5, used: 5 },
      });
      expect(await counters()).toEqual({ lifetime: 5, "2026-03": 5 });
    });

    it("rolls back the unconditional row too when the judged row refuses (team: lifetime first, month judged)", async () => {
      await setPlan("team");
      await setCounter("lifetime", 10);
      await setCounter("2026-03", 1300);

      const error = await errorOf(consume());

      expect(error).toMatchObject({
        details: { reason: "classifications", limit: 1300, used: 1300 },
      });
      expect(await counters()).toEqual({ lifetime: 10, "2026-03": 1300 });
    });

    it("allows exactly up to the limit in one step and refuses one more", async () => {
      await setPlan("team");
      await setCounter("2026-03", 1295);
      await consume(5);
      expect((await counters())["2026-03"]).toBe(1300);
      await expect(consume(1)).rejects.toMatchObject({ status: 403 });
    });

    it("refuses an amount above the limit even when nothing was used yet", async () => {
      const error = await errorOf(consume(6));
      expect(error).toMatchObject({ details: { reason: "classifications", limit: 5, used: 0 } });
      expect(await counters()).toEqual({});
    });

    it("a new month starts at zero on a monthly plan and keeps the lifetime total", async () => {
      await setPlan("solo");
      await setCounter("2026-03", 500);
      await setCounter("lifetime", 500);
      await expect(consume()).rejects.toMatchObject({ status: 403 });

      clock.set(new Date("2026-04-01T00:00:00.000Z"));
      await consume();

      expect(await counters()).toEqual({ lifetime: 501, "2026-03": 500, "2026-04": 1 });
    });

    it("a plan change by SQL changes which row is judged, and a downgrade can show used above the limit", async () => {
      await setPlan("team");
      for (let index = 0; index < 7; index += 1) {
        await consume();
      }
      expect(await counters()).toEqual({ lifetime: 7, "2026-03": 7 });

      await setPlan("free");
      const error = await errorOf(consume());

      expect(error).toMatchObject({ details: { reason: "classifications", limit: 5, used: 7 } });
      expect(await counters()).toEqual({ lifetime: 7, "2026-03": 7 });
    });

    it("answers not_found for a workspace that does not exist", async () => {
      const other = parseWorkspaceId(randomUUID());
      const error = await errorOf(
        runner.run((tx) => service.consumeClassifications(other, 1, clock.now(), tx)),
      );
      expect(error).toMatchObject({ status: 404, code: "not_found" });
    });

    it("keeps another workspace's counters apart", async () => {
      const other = parseWorkspaceId(randomUUID());
      await database.pool.query(
        "INSERT INTO workspaces (id, name, plan) VALUES ($1, 'O', 'free')",
        [other],
      );
      await consume();
      await runner.run((tx) => service.consumeClassifications(other, 2, clock.now(), tx));
      const rows = await database.pool.query<{
        workspace_id: string;
        classifications_used: number;
      }>(
        "SELECT workspace_id, classifications_used FROM usage_counters WHERE period_key = 'lifetime' ORDER BY classifications_used",
      );
      expect(rows.rows.map((row) => [row.workspace_id, row.classifications_used])).toEqual([
        [workspaceId, 1],
        [other, 2],
      ]);
    });
  });

  describe("at the same moment", () => {
    async function waitForLockWaiters(expected: number): Promise<void> {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const result = await control.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (result.rows[0]?.waiting === expected) {
          return;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`Expected ${expected} requests to wait for a lock`);
    }

    // A test client holds one counter row. The requests are started one by one,
    // each only after the one before waits for a lock (seen in pg_stat_activity),
    // so the queue order is the order of the list. Then the lock is released.
    async function runWhileRowLocked(
      periodKey: string,
      amounts: number[],
    ): Promise<PromiseSettledResult<void>[]> {
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query(
          "SELECT 1 FROM usage_counters WHERE workspace_id = $1 AND period_key = $2 FOR UPDATE",
          [workspaceId, periodKey],
        );
        const requests: Promise<void>[] = [];
        for (const [index, amount] of amounts.entries()) {
          requests.push(consume(amount));
          await waitForLockWaiters(index + 1);
        }
        await blocker.query("ROLLBACK");
        return await Promise.allSettled(requests);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
    }

    it("lets exactly one of two requests take the last unit of a free workspace", async () => {
      await setCounter("lifetime", 4);

      const [first, second] = await runWhileRowLocked("lifetime", [1, 1]);

      expect(first?.status).toBe("fulfilled");
      expect(second?.status).toBe("rejected");
      expect(second?.status === "rejected" ? second.reason : undefined).toMatchObject({
        status: 403,
        details: { reason: "classifications", limit: 5, used: 5 },
      });
      expect(await counters()).toEqual({ lifetime: 5, "2026-03": 1 });
    });

    it("lets both through when two units are free (control)", async () => {
      await setCounter("lifetime", 3);

      const results = await runWhileRowLocked("lifetime", [1, 1]);

      expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
      expect(await counters()).toEqual({ lifetime: 5, "2026-03": 2 });
    });

    it("on a monthly plan the first lock is the lifetime row, so the requests queue there and cannot deadlock", async () => {
      await setPlan("team");
      await setCounter("lifetime", 40);
      await setCounter("2026-03", 1299);

      // The test holds the month row. The first request takes the lifetime row and
      // waits for the month row. The second waits for the lifetime row.
      const [first, second] = await runWhileRowLocked("2026-03", [1, 1]);

      expect(first?.status).toBe("fulfilled");
      expect(second?.status).toBe("rejected");
      expect(second?.status === "rejected" ? second.reason : undefined).toMatchObject({
        status: 403,
        details: { reason: "classifications", limit: 1300, used: 1300 },
      });
      expect(await counters()).toEqual({ lifetime: 41, "2026-03": 1300 });
    });
  });
});
