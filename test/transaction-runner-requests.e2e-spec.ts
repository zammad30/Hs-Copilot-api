import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createTestApp } from "./support/create-test-app.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";
import { TransactionRunnerRoutesModule } from "./support/transaction-runner-routes.module.js";

// docs/deploy-checklist.md: the nested-run detection through real Nest requests.
describe("TransactionRunner inside Nest requests (e2e)", () => {
  let database: TestDatabase;
  let app: NestExpressApplication;

  beforeAll(async () => {
    database = await createTestDatabase();
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await database.reset();
    app = await createTestApp({
      databaseUrl: database.url,
      extraModules: [TransactionRunnerRoutesModule],
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  async function workspaceIds(): Promise<string[]> {
    const result = await database.pool.query<{ id: string }>("SELECT id FROM workspaces");
    return result.rows.map((row) => row.id);
  }

  it("answers 500 and rolls back when a request nests run, and leaks nothing", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const id = randomUUID();

    const response = await testRequest(app).post(`/api/v1/tx-probe/nested?id=${id}`);

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      error: { code: "internal_error", message: "Something went wrong" },
    });
    expect(JSON.stringify(response.body)).not.toContain("Nested");
    expect(await workspaceIds()).toEqual([]);
    expect(database.pool.waitingCount).toBe(0);
    expect(database.pool.idleCount).toBe(database.pool.totalCount);
  });

  it("lets a normal request run after a nested one failed", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    await testRequest(app).post(`/api/v1/tx-probe/nested?id=${randomUUID()}`).expect(500);

    const id = randomUUID();
    await testRequest(app).post(`/api/v1/tx-probe/commit?id=${id}&name=after`).expect(201);

    expect(await workspaceIds()).toEqual([id]);
  });

  it("does not mix parallel requests: each commits its own row, a nested one rolls back alone", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const first = randomUUID();
    const second = randomUUID();
    const failing = randomUUID();

    const responses = await Promise.all([
      testRequest(app).post(`/api/v1/tx-probe/commit?id=${first}&name=one`),
      testRequest(app).post(`/api/v1/tx-probe/nested?id=${failing}`),
      testRequest(app).post(`/api/v1/tx-probe/commit?id=${second}&name=two`),
    ]);

    expect(responses.map((response) => response.status)).toEqual([201, 500, 201]);
    expect((await workspaceIds()).sort()).toEqual([first, second].sort());
  });
});
