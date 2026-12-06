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

describe("UsageService.consumeBatch and assertBatchUploadAllowed (real Postgres)", () => {
  let database: TestDatabase;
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
    await database.pool.query("INSERT INTO workspaces (id, name, plan) VALUES ($1, 'W', 'solo')", [
      workspaceId,
    ]);
  });

  async function setPlan(plan: string): Promise<void> {
    await database.pool.query("UPDATE workspaces SET plan = $1 WHERE id = $2", [plan, workspaceId]);
  }

  async function setCounter(periodKey: string, classifications: number, uploads: number) {
    await database.pool.query(
      `INSERT INTO usage_counters (workspace_id, period_key, classifications_used, batch_uploads_used)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (workspace_id, period_key) DO UPDATE
       SET classifications_used = $3, batch_uploads_used = $4`,
      [workspaceId, periodKey, classifications, uploads],
    );
  }

  async function counters(): Promise<Record<string, [number, number]>> {
    const result = await database.pool.query<{
      period_key: string;
      classifications_used: number;
      batch_uploads_used: number;
    }>(
      "SELECT period_key, classifications_used, batch_uploads_used FROM usage_counters WHERE workspace_id = $1",
      [workspaceId],
    );
    return Object.fromEntries(
      result.rows.map((row) => [
        row.period_key,
        [row.classifications_used, row.batch_uploads_used],
      ]),
    );
  }

  function consume(rows: number): Promise<void> {
    return runner.run((tx) => service.consumeBatch(workspaceId, rows, clock.now(), tx));
  }

  describe("one request at a time", () => {
    it("counts rows and one upload in both the lifetime row and the month row", async () => {
      await consume(10);
      await consume(5);
      expect(await counters()).toEqual({ lifetime: [15, 2], "2026-03": [15, 2] });
    });

    it.each([
      ["free", "feature", 0, 0],
      ["solo", "batch_uploads", 3, 3],
      ["solo", "classifications", 500, 0],
      ["team", "batch_uploads", 10, 10],
    ])("refuses on %s with reason %s and changes nothing", async (plan, reason, limit, used) => {
      await setPlan(plan);
      if (reason === "batch_uploads") {
        await setCounter("2026-03", 0, used);
        await setCounter("lifetime", 0, used);
      }
      if (reason === "classifications") {
        await setCounter("2026-03", 499, 0);
        await setCounter("lifetime", 499, 0);
      }
      const before = await counters();

      const error = await errorOf(consume(2));

      expect(error).toMatchObject({ status: 403, code: "plan_limit_reached" });
      expect((error as { details: { reason: string } }).details.reason).toBe(reason);
      if (reason === "batch_uploads") {
        expect(error).toMatchObject({ details: { limit, used } });
      }
      if (reason === "classifications") {
        expect(error).toMatchObject({ details: { limit, used: 499 } });
      }
      if (reason === "feature") {
        expect(error).toMatchObject({ details: { limit: 0, used: 0 } });
      }
      expect(await counters()).toEqual(before);
    });

    it("names batch_uploads first when both limits would be passed", async () => {
      await setCounter("2026-03", 499, 3);
      await setCounter("lifetime", 499, 3);
      const error = await errorOf(consume(10));
      expect((error as { details: { reason: string } }).details.reason).toBe("batch_uploads");
    });

    it("allows exactly the remaining quota, and refuses an amount above the limit without a write", async () => {
      await setCounter("2026-03", 450, 0);
      await setCounter("lifetime", 450, 0);
      await consume(50);
      expect((await counters())["2026-03"]).toEqual([500, 1]);

      await database.reset();
      await database.pool.query(
        "INSERT INTO workspaces (id, name, plan) VALUES ($1, 'W', 'solo')",
        [workspaceId],
      );
      expect(await errorOf(consume(501))).toMatchObject({ details: { reason: "classifications" } });
      expect(await counters()).toEqual({});
    });

    it("starts a new month at zero uploads and keeps the lifetime total", async () => {
      await setCounter("2026-03", 30, 3);
      await setCounter("lifetime", 30, 3);
      clock.set(new Date("2026-04-02T00:00:00.000Z"));
      await consume(4);
      expect(await counters()).toEqual({
        lifetime: [34, 4],
        "2026-03": [30, 3],
        "2026-04": [4, 1],
      });
    });

    it("assertBatchUploadAllowed answers feature and batch_uploads before anything is parsed, and gives the limits", async () => {
      await setPlan("free");
      expect(
        await errorOf(service.assertBatchUploadAllowed(workspaceId, clock.now())),
      ).toMatchObject({
        details: { reason: "feature", limit: 0, used: 0 },
      });
      await setPlan("solo");
      expect(await service.assertBatchUploadAllowed(workspaceId, clock.now())).toEqual({
        uploadsPerMonth: 3,
        maxRows: 50,
      });
      await setCounter("2026-03", 0, 3);
      expect(
        await errorOf(service.assertBatchUploadAllowed(workspaceId, clock.now())),
      ).toMatchObject({
        details: { reason: "batch_uploads", limit: 3, used: 3 },
      });
    });

    it("answers not_found for a workspace that does not exist", async () => {
      const other = parseWorkspaceId(randomUUID());
      const error = await errorOf(
        runner.run((tx) => service.consumeBatch(other, 1, clock.now(), tx)),
      );
      expect(error).toMatchObject({ status: 404, code: "not_found" });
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

    it("lets exactly one of two uploads take the last upload of the month, the other gets batch_uploads", async () => {
      await setCounter("lifetime", 0, 2);
      await setCounter("2026-03", 0, 2);
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query(
          "SELECT 1 FROM usage_counters WHERE workspace_id = $1 AND period_key = 'lifetime' FOR UPDATE",
          [workspaceId],
        );
        const first = consume(5);
        await waitForLockWaiters(1);
        const second = consume(5);
        await waitForLockWaiters(2);
        await blocker.query("ROLLBACK");

        const results = await Promise.allSettled([first, second]);

        expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
        const reason = results[1];
        expect(reason?.status === "rejected" ? reason.reason : undefined).toMatchObject({
          details: { reason: "batch_uploads", limit: 3, used: 3 },
        });
        expect(await counters()).toEqual({ lifetime: [5, 3], "2026-03": [5, 3] });
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
    });
  });
});
