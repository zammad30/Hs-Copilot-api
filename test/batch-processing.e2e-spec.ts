import { randomUUID } from "node:crypto";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Pool } from "pg";
import request from "supertest";
import { parseWorkspaceId } from "../src/common/ids/workspace-id.js";
import { BatchProcessor } from "../src/modules/batches/batch-processor.js";
import { batchResponseSchema } from "../src/modules/batches/batches.schemas.js";
import { classificationResponseSchema } from "../src/modules/classifications/classifications.schemas.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS, SLOW_FLOW_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const BATCHES = "/api/v1/batches";
const CLASSIFICATIONS = "/api/v1/classifications";
const START = "2026-03-01T12:00:00.000Z";
const DAY_MS = 24 * 3600 * 1000;

// Two descriptions the stub engine knows: headphones get 88.5, the rest 41.0.
function csvOf(headphones: number, others = 0): string {
  const rows = [
    ...Array.from({ length: headphones }, (_, i) => `H${i},Wireless headphones ${i}`),
    ...Array.from({ length: others }, (_, i) => `W${i},Plain widget ${i}`),
  ];
  return `SKU,Description\n${rows.join("\n")}\n`;
}

async function waitFor(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await check()) {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

describe("batch processing, pause, resume and bulk approve (e2e)", () => {
  let database: TestDatabase;
  let control: Pool;
  let app: NestExpressApplication;
  let clock: FakeClock;
  let admin: SignedInUser;
  let reviewer: SignedInUser;
  let analyst: SignedInUser;
  let runSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    database = await createTestDatabase();
    control = new Pool({ connectionString: database.url, max: 4 });
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await control.end();
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await database.reset();
    clock = new FakeClock(START);
    app = await createTestApp({ databaseUrl: database.url, clock });
    const now = clock.now();
    admin = await createSignedInUser(database, { now, role: "admin", name: "Alex Admin" });
    reviewer = await createSignedInUser(database, {
      now,
      role: "reviewer",
      name: "Mina Reviewer",
      workspaceId: admin.workspaceId,
    });
    analyst = await createSignedInUser(database, {
      now,
      role: "analyst",
      workspaceId: admin.workspaceId,
    });
    await database.pool.query(
      "INSERT INTO review_rules (workspace_id, created_at, updated_at) VALUES ($1, $2, $2)",
      [admin.workspaceId, now],
    );
    await database.pool.query("UPDATE workspaces SET plan = 'team' WHERE id = $1", [
      admin.workspaceId,
    ]);
    runSpy = vi.spyOn(BatchProcessor.prototype, "run");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  // One chunk of the real processor, called directly, so a test decides when it runs.
  function chunk(batchId: string): Promise<number> {
    return app.get(BatchProcessor).processChunk(parseWorkspaceId(admin.workspaceId), batchId);
  }

  function holdProcessing(): void {
    runSpy.mockResolvedValue(undefined);
  }

  function releaseProcessing(): void {
    runSpy.mockRestore();
  }

  async function upload(csv: string, cookie = analyst.cookie): Promise<string> {
    const response = await testRequest(app)
      .post(BATCHES)
      .set("Cookie", cookie)
      .field("mapping", JSON.stringify({ description: "Description", sku: "SKU" }))
      .field("jurisdiction", "US_HTS")
      .attach("file", Buffer.from(csv), { filename: "items.csv", contentType: "text/csv" });
    expect(response.status).toBe(201);
    return response.body.id;
  }

  async function batchRow(id: string) {
    const result = await database.pool.query<{
      classified: number;
      failed: number;
      total: number;
      is_paused: boolean;
      updated_at: Date;
    }>("SELECT classified, failed, total, is_paused, updated_at FROM batches WHERE id = $1", [id]);
    return result.rows[0];
  }

  async function waitComplete(id: string): Promise<void> {
    await waitFor(async () => {
      const row = await batchRow(id);
      return row !== undefined && row.classified + row.failed === row.total;
    }, "the batch to complete");
  }

  function get(path: string, cookie = analyst.cookie): request.Test {
    return testRequest(app).get(`${BATCHES}/${path}`).set("Cookie", cookie);
  }

  function post(path: string, body?: unknown, cookie = analyst.cookie): request.Test {
    const call = testRequest(app).post(`${BATCHES}/${path}`).set("Cookie", cookie);
    return body === undefined ? call : call.send(body as object);
  }

  async function rowIds(id: string): Promise<string[]> {
    const result = await database.pool.query<{ id: string }>(
      "SELECT id FROM classifications WHERE batch_id = $1 ORDER BY batch_row",
      [id],
    );
    return result.rows.map((row) => row.id);
  }

  async function countOf(table: string): Promise<number> {
    const result = await database.pool.query<{ total: string }>(
      `SELECT count(*) AS total FROM ${table}`,
    );
    return Number(result.rows[0]?.total);
  }

  describe("processing", () => {
    it(
      "completes every row after the response, like POST /classifications does, and counts them",
      async () => {
        const id = await upload(csvOf(30));
        await waitComplete(id);

        const batch = await get(id);
        expect(batchResponseSchema.parse(batch.body)).toMatchObject({
          total: 30,
          classified: 30,
          failed: 0,
          status: "complete",
        });
        const items = await get(`${id}/items?pageSize=50`);
        expect(items.body.total).toBe(30);
        for (const item of items.body.items as { id: string }[]) {
          const detail = await testRequest(app)
            .get(`${CLASSIFICATIONS}/${item.id}`)
            .set("Cookie", analyst.cookie);
          const parsed = classificationResponseSchema.parse(detail.body);
          expect(parsed).toMatchObject({ status: "needs_review", confidence: 88.5 });
          expect(parsed.suggestedCode).toMatch(/^8518\.30\./);
          expect(parsed.model).toEqual({ version: "stub-1", isSample: true });
          expect(parsed.path?.at(-1)?.code).toBe(parsed.suggestedCode);
          expect(parsed.auditTrail.map((entry) => [entry.action, entry.actor])).toEqual([
            ["created", analyst.name],
            ["research_completed", "AI agent"],
          ]);
          const run = await testRequest(app)
            .get(`/api/v1/agent-runs/${String(parsed.agentRunId)}`)
            .set("Cookie", analyst.cookie);
          expect(run.body.steps.every((step: { state: string }) => step.state === "done")).toBe(
            true,
          );
        }
        const usage = await database.pool.query(
          "SELECT classifications_used, batch_uploads_used FROM usage_counters WHERE period_key = 'lifetime'",
        );
        expect(usage.rows).toEqual([{ classifications_used: 30, batch_uploads_used: 1 }]);
      },
      SLOW_FLOW_TEST_TIMEOUT_MS,
    );

    it("is resumed by a poll after a restart, by GET /items too, and a complete batch starts nothing", async () => {
      holdProcessing();
      const id = await upload(csvOf(3));
      expect((await batchRow(id))?.classified).toBe(0);

      releaseProcessing();
      await get(id);
      await waitComplete(id);

      holdProcessing();
      const second = await upload(csvOf(2));
      releaseProcessing();
      await get(`${second}/items`);
      await waitComplete(second);

      const spy = vi.spyOn(BatchProcessor.prototype, "run");
      await get(id);
      await get(`${id}/items`);
      expect(spy).not.toHaveBeenCalled();
    });

    it("never works on an expired row, and never waits for a row that is locked", async () => {
      holdProcessing();
      const id = await upload(csvOf(3));
      const [first, second] = await rowIds(id);
      await database.pool.query("UPDATE classifications SET created_at = $1 WHERE id = $2", [
        new Date(clock.now().getTime() - 800 * DAY_MS),
        first,
      ]);
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT 1 FROM classifications WHERE id = $1 FOR UPDATE", [second]);
        expect(await chunk(id)).toBe(1);
        await blocker.query("ROLLBACK");
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
      expect(await chunk(id)).toBe(1);
      expect(await chunk(id)).toBe(0);
      const states = await database.pool.query(
        "SELECT status FROM classifications WHERE batch_id = $1 ORDER BY batch_row",
        [id],
      );
      expect(states.rows.map((row) => row.status)).toEqual([
        "pending",
        "needs_review",
        "needs_review",
      ]);
    });
  });

  describe("pause and resume", () => {
    it("pauses and resumes, and a paused batch is not processed", async () => {
      holdProcessing();
      const id = await upload(csvOf(3));

      const paused = await post(`${id}/pause`);
      expect(paused.status).toBe(200);
      expect(batchResponseSchema.parse(paused.body).status).toBe("paused");
      expect(await chunk(id)).toBe(0);
      releaseProcessing();
      await get(id);
      await get(`${id}/items`);
      expect(await chunk(id)).toBe(0);
      expect((await batchRow(id))?.classified).toBe(0);

      const resumed = await post(`${id}/resume`);
      expect(batchResponseSchema.parse(resumed.body).status).toBe("processing");
      await waitComplete(id);
    });

    it("answers 200 and writes nothing for pausing a paused and resuming a running batch", async () => {
      holdProcessing();
      const id = await upload(csvOf(2));
      const running = await post(`${id}/resume`);
      expect(running.status).toBe(200);
      const before = await batchRow(id);
      await post(`${id}/pause`);
      const afterPause = await batchRow(id);
      const again = await post(`${id}/pause`);
      expect([again.status, again.body.status]).toEqual([200, "paused"]);
      expect((await batchRow(id))?.updated_at).toEqual(afterPause?.updated_at);
      expect(before?.is_paused).toBe(false);
    });

    it("is 409 invalid_state on a complete batch, for both", async () => {
      const id = await upload(csvOf(2));
      await waitComplete(id);
      for (const action of ["pause", "resume"]) {
        const response = await post(`${id}/${action}`);
        expect([response.status, response.body.error.code]).toEqual([409, "invalid_state"]);
      }
    });

    it("is 401 without a session and 404 for malformed, unknown and other workspace ids", async () => {
      holdProcessing();
      const id = await upload(csvOf(1));
      const other = await createSignedInUser(database, { now: clock.now(), role: "admin" });
      for (const action of ["pause", "resume"]) {
        expect((await testRequest(app).post(`${BATCHES}/${id}/${action}`)).status).toBe(401);
        for (const [target, cookie] of [
          ["nope", analyst.cookie],
          [randomUUID(), analyst.cookie],
          [id, other.cookie],
        ] as const) {
          const response = await post(`${target}/${action}`, undefined, cookie);
          expect([response.status, response.body.error.code]).toEqual([404, "not_found"]);
        }
      }
    });

    it("lets a request that waits for a running chunk pause the batch right after it", async () => {
      holdProcessing();
      const id = await upload(csvOf(3));
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT 1 FROM batches WHERE id = $1 FOR UPDATE", [id]);
        const pending = Promise.resolve(post(`${id}/pause`));
        await waitForLockWaiters(1);
        await blocker.query("ROLLBACK");
        expect((await pending).body.status).toBe("paused");
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
      expect(await chunk(id)).toBe(0);
    });

    it("leaves a batch that another caller is working on alone", async () => {
      holdProcessing();
      const id = await upload(csvOf(3));
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT 1 FROM batches WHERE id = $1 FOR UPDATE", [id]);
        expect(await chunk(id)).toBe(0);
        await blocker.query("ROLLBACK");
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
      expect(await chunk(id)).toBe(3);
      expect((await batchRow(id))?.classified).toBe(3);
    });
  });

  async function waitForLockWaiters(expected: number): Promise<void> {
    await waitFor(async () => {
      const result = await control.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      return result.rows[0]?.waiting === expected;
    }, `${expected} requests to wait for a lock`);
  }

  describe("a pending row that is deleted or expires counts as failed", () => {
    it("deleting a pending row bumps failed in the same transaction, a completed row does not, and the batch can complete", async () => {
      holdProcessing();
      const id = await upload(csvOf(3));
      const [first, second, third] = await rowIds(id);
      const removed = await testRequest(app)
        .delete(`${CLASSIFICATIONS}/${String(first)}`)
        .set("Cookie", reviewer.cookie);
      expect(removed.status).toBe(204);
      expect(await batchRow(id)).toMatchObject({ failed: 1, classified: 0, total: 3 });

      expect(await chunk(id)).toBe(2);
      expect(await batchRow(id)).toMatchObject({ failed: 1, classified: 2 });
      expect((await get(id)).body.status).toBe("complete");

      await testRequest(app)
        .delete(`${CLASSIFICATIONS}/${String(second)}`)
        .set("Cookie", reviewer.cookie);
      expect(await batchRow(id)).toMatchObject({ failed: 1, classified: 2 });
      expect(third).toBeDefined();
    });

    it("the expired cleanup bumps failed for a pending row and not for a classified one", async () => {
      holdProcessing();
      const id = await upload(csvOf(3));
      const [first, second] = await rowIds(id);
      await chunk(id);
      await database.pool.query(
        "UPDATE classifications SET status = 'pending', suggested_code = '' WHERE id = $1",
        [first],
      );
      await database.pool.query("UPDATE batches SET classified = 2 WHERE id = $1", [id]);
      const old = new Date(clock.now().getTime() - 800 * DAY_MS);
      await database.pool.query("UPDATE classifications SET created_at = $1 WHERE id = ANY($2)", [
        old,
        [first, second],
      ]);

      await testRequest(app)
        .post(CLASSIFICATIONS)
        .set("Cookie", analyst.cookie)
        .send({ description: "Plain widget", attributes: {}, jurisdiction: "US_HTS" })
        .expect(201);
      await waitFor(async () => (await rowIds(id)).length === 1, "the cleanup");

      expect(await batchRow(id)).toMatchObject({ failed: 1, classified: 2, total: 3 });
    });

    it("removes a batch that no record points at any more, after the next batch write", async () => {
      holdProcessing();
      const id = await upload(csvOf(2));
      for (const rowId of await rowIds(id)) {
        await testRequest(app)
          .delete(`${CLASSIFICATIONS}/${rowId}`)
          .set("Cookie", reviewer.cookie)
          .expect(204);
      }
      expect(await batchRow(id)).toMatchObject({ failed: 2, total: 2 });
      expect((await get(id)).body.status).toBe("complete");

      // The cleanup runs at most once a minute per process, and the clock is frozen.
      clock.set(new Date(clock.now().getTime() + 2 * 60 * 1000));
      await upload(csvOf(1));
      await waitFor(async () => (await countOf("batches")) === 1, "the empty batch cleanup");
      expect((await get(id)).status).toBe(404);
    });
  });

  describe("POST /batches/:id/bulk-approve", () => {
    async function processed(headphones: number, others: number): Promise<string> {
      const id = await upload(csvOf(headphones, others));
      await waitComplete(id);
      return id;
    }

    function approve(id: string, body: unknown, cookie = reviewer.cookie): request.Test {
      return post(`${id}/bulk-approve`, body, cookie);
    }

    it("approves the needs_review rows at or above the minimum, writes one entry each, and counts the rest as skipped", async () => {
      const id = await processed(3, 2);

      const response = await approve(id, { minConfidence: 80 });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ approved: 3, skipped: 2 });
      const rows = await database.pool.query(
        `SELECT status, final_code, suggested_code, prev_status, confidence FROM classifications
         WHERE batch_id = $1 ORDER BY batch_row`,
        [id],
      );
      expect(rows.rows.map((row) => [row.status, row.prev_status])).toEqual([
        ["approved", "needs_review"],
        ["approved", "needs_review"],
        ["approved", "needs_review"],
        ["needs_review", null],
        ["needs_review", null],
      ]);
      expect(rows.rows[0]?.final_code).toBe(rows.rows[0]?.suggested_code);
      const entries = await database.pool.query(
        "SELECT actor, detail FROM classification_audit_entries WHERE action = 'approved'",
      );
      expect(entries.rows).toEqual(
        Array(3).fill({ actor: "Mina Reviewer", detail: "Approved in bulk at 80% or higher" }),
      );

      const firstId = (await rowIds(id))[0];
      const undo = await testRequest(app)
        .post(`${CLASSIFICATIONS}/${String(firstId)}/decision`)
        .set("Cookie", reviewer.cookie)
        .send({ action: "undo" });
      expect(undo.body.status).toBe("needs_review");
    });

    it("includes the boundary, skips already approved rows, and 0 approves everything left", async () => {
      const id = await processed(2, 2);
      expect((await approve(id, { minConfidence: 88.5 })).body).toEqual({
        approved: 2,
        skipped: 2,
      });
      expect((await approve(id, { minConfidence: 88.5 })).body).toEqual({
        approved: 0,
        skipped: 4,
      });
      expect((await approve(id, { minConfidence: 0 }, admin.cookie)).body).toEqual({
        approved: 2,
        skipped: 2,
      });
    });

    it("skips rows that have no result yet and expired rows", async () => {
      holdProcessing();
      const id = await upload(csvOf(2));
      expect((await approve(id, { minConfidence: 0 })).body).toEqual({ approved: 0, skipped: 2 });
      await chunk(id);
      await database.pool.query("UPDATE classifications SET created_at = $1 WHERE batch_row = 2", [
        new Date(clock.now().getTime() - 800 * DAY_MS),
      ]);
      expect((await approve(id, { minConfidence: 0 })).body).toEqual({ approved: 1, skipped: 0 });
    });

    it.each([
      ["a missing minimum", {}],
      ["a minimum above 100", { minConfidence: 100.5 }],
      ["a negative minimum", { minConfidence: -1 }],
      ["a string", { minConfidence: "80" }],
      ["an unknown field", { minConfidence: 80, extra: 1 }],
    ])("is 422 for %s, before the 404", async (_name, body) => {
      const response = await approve(randomUUID(), body);
      expect([response.status, response.body.error.code]).toEqual([422, "validation_error"]);
    });

    it("is 403 for an analyst, 401 without a session, 404 for other ids", async () => {
      const id = await processed(1, 0);
      const denied = await approve(id, { minConfidence: 0 }, analyst.cookie);
      expect([denied.status, denied.body.error.code]).toEqual([403, "forbidden"]);
      expect(
        (await testRequest(app).post(`${BATCHES}/${id}/bulk-approve`).send({ minConfidence: 0 }))
          .status,
      ).toBe(401);
      const other = await createSignedInUser(database, { now: clock.now(), role: "admin" });
      for (const [target, cookie] of [
        ["nope", reviewer.cookie],
        [randomUUID(), reviewer.cookie],
        [id, other.cookie],
      ] as const) {
        expect((await approve(target, { minConfidence: 0 }, cookie)).status).toBe(404);
      }
      expect(
        (await database.pool.query("SELECT 1 FROM classifications WHERE status = 'approved'"))
          .rowCount,
      ).toBe(0);
    });

    describe("at the same moment", () => {
      async function raceOnRow(
        rowId: string,
        calls: (() => request.Test)[],
      ): Promise<request.Response[]> {
        const blocker = await control.connect();
        try {
          await blocker.query("BEGIN");
          await blocker.query("SELECT 1 FROM classifications WHERE id = $1 FOR UPDATE", [rowId]);
          const pending: Promise<request.Response>[] = [];
          for (const [index, call] of calls.entries()) {
            pending.push(Promise.resolve(call()));
            await waitForLockWaiters(index + 1);
          }
          await blocker.query("ROLLBACK");
          return await Promise.all(pending);
        } finally {
          await blocker.query("ROLLBACK");
          blocker.release();
        }
      }

      function decide(rowId: string, body: unknown): request.Test {
        return testRequest(app)
          .post(`${CLASSIFICATIONS}/${rowId}/decision`)
          .set("Cookie", reviewer.cookie)
          .send(body as object);
      }

      it("a reject that queued first wins, and the bulk approve skips that row", async () => {
        const id = await processed(3, 0);
        const [target] = await rowIds(id);
        const [rejected, bulk] = await raceOnRow(String(target), [
          () => decide(String(target), { action: "reject", reason: "Wrong" }),
          () => approve(id, { minConfidence: 0 }, admin.cookie),
        ]);
        expect(rejected?.status).toBe(200);
        expect(bulk?.body).toEqual({ approved: 2, skipped: 1 });
        const row = await database.pool.query("SELECT status FROM classifications WHERE id = $1", [
          target,
        ]);
        expect(row.rows[0]?.status).toBe("rejected");
      });

      it("a bulk approve that queued first approves the row, then the reject changes it and the snapshot is the approve", async () => {
        const id = await processed(3, 0);
        const [target] = await rowIds(id);
        const [bulk, rejected] = await raceOnRow(String(target), [
          () => approve(id, { minConfidence: 0 }, admin.cookie),
          () => decide(String(target), { action: "reject", reason: "Wrong" }),
        ]);
        expect(bulk?.body).toEqual({ approved: 3, skipped: 0 });
        expect(rejected?.status).toBe(200);
        const row = await database.pool.query(
          "SELECT status, prev_status FROM classifications WHERE id = $1",
          [target],
        );
        expect(row.rows[0]).toEqual({ status: "rejected", prev_status: "approved" });
      });

      it("a delete that queued first removes the row, and the bulk approve finds the rest", async () => {
        const id = await processed(3, 0);
        const [target] = await rowIds(id);
        const [deleted, bulk] = await raceOnRow(String(target), [
          () =>
            testRequest(app)
              .delete(`${CLASSIFICATIONS}/${String(target)}`)
              .set("Cookie", reviewer.cookie),
          () => approve(id, { minConfidence: 0 }, admin.cookie),
        ]);
        expect(deleted?.status).toBe(204);
        expect(bulk?.body).toEqual({ approved: 2, skipped: 0 });
        expect(await batchRow(id)).toMatchObject({ failed: 0, classified: 3 });
      });
    });
  });
});
