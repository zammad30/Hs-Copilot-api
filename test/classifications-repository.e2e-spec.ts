import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { readDatabaseErrorCode } from "../src/common/errors/error-code.js";
import { parseWorkspaceId } from "../src/common/ids/workspace-id.js";
import { TransactionRunner } from "../src/database/transaction-runner.js";
import { AgentRunRepository } from "../src/modules/agent-runs/agent-runs.repository.js";
import { ClassificationRepository } from "../src/modules/classifications/classifications.repository.js";
import type { NewClassification } from "../src/modules/classifications/classifications.repository.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const WS = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const OTHER_WS = parseWorkspaceId("5d1c3a77-2b4e-4f60-8a19-9c7e0b6d4e33");
const T0 = new Date("2026-03-01T12:00:00.000Z");
const DAY_MS = 24 * 3600 * 1000;

const PATH = [
  { level: "chapter", code: "85", title: "Chapter 85 (sample title)", isSample: true },
  { level: "national", code: "8518.30.0000", title: "National (sample title)", isSample: true },
] as const;

function newRow(overrides: Partial<NewClassification> = {}): NewClassification {
  return {
    id: randomUUID(),
    description: "Wireless headphones",
    sku: "SKU-1",
    material: "plastic",
    jurisdiction: "US_HTS",
    suggestedCode: "8518300000",
    confidence: 88.5,
    status: "needs_review",
    candidates: [
      {
        code: "8518300000",
        title: "Headphones (sample)",
        confidence: 88.5,
        reasoning: [{ title: "Why", body: "Because" }],
      },
    ],
    evidence: [{ kind: "ruling", title: "R", reference: "SAMPLE-1", excerpt: "x", isSample: true }],
    path: PATH,
    model: { version: "stub-1", isSample: true },
    createdBy: "Mina Lee",
    now: T0,
    ...overrides,
  };
}

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("ClassificationRepository and AgentRunRepository (real Postgres)", () => {
  let database: TestDatabase;
  let control: Pool;
  let repository: ClassificationRepository;
  let runs: AgentRunRepository;
  let runner: TransactionRunner;

  beforeAll(async () => {
    database = await createTestDatabase();
    control = new Pool({ connectionString: database.url, max: 2 });
    const db = drizzle({ client: database.pool });
    repository = new ClassificationRepository(db);
    runs = new AgentRunRepository(db);
    runner = new TransactionRunner(database.pool);
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await control.end();
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await database.reset();
    for (const id of [WS, OTHER_WS]) {
      await database.pool.query("INSERT INTO workspaces (id, name) VALUES ($1, 'W')", [id]);
    }
  });

  async function count(table: string): Promise<number> {
    const result = await database.pool.query<{ total: string }>(
      `SELECT count(*) AS total FROM ${table}`,
    );
    return Number(result.rows[0]?.total);
  }

  describe("insert and findById", () => {
    it("round-trips every field, with the confidence as a number and the jsonb parsed", async () => {
      const row = newRow();
      await repository.insert(WS, row);

      const found = await repository.findById(WS, row.id);

      expect(found).toEqual({
        id: row.id,
        workspaceId: WS,
        description: "Wireless headphones",
        sku: "SKU-1",
        material: "plastic",
        intendedUse: null,
        origin: null,
        jurisdiction: "US_HTS",
        suggestedCode: "8518300000",
        finalCode: null,
        overridden: false,
        confidence: 88.5,
        status: "needs_review",
        candidates: row.candidates,
        evidence: row.evidence,
        path: PATH,
        model: { version: "stub-1", isSample: true },
        createdBy: "Mina Lee",
        snapshot: null,
        createdAt: T0,
        updatedAt: T0,
        agentRunId: null,
      });
      expect(typeof found?.confidence).toBe("number");
    });

    it("stores the placeholder of a working run: no code, zero confidence, no model, no path", async () => {
      const row = newRow({
        suggestedCode: "",
        confidence: 0,
        status: "pending",
        candidates: [],
        evidence: [],
        path: null,
        model: null,
      });
      await repository.insert(WS, row);
      expect(await repository.findById(WS, row.id)).toMatchObject({
        suggestedCode: "",
        confidence: 0,
        status: "pending",
        candidates: [],
        path: null,
        model: null,
      });
    });

    it("is scoped by workspace: another workspace finds nothing", async () => {
      const row = newRow();
      await repository.insert(WS, row);
      expect(await repository.findById(OTHER_WS, row.id)).toBeUndefined();
      expect(await repository.findById(WS, randomUUID())).toBeUndefined();
    });

    it("does not find a record created at or before the cutoff, and finds a later one", async () => {
      const row = newRow();
      await repository.insert(WS, row);
      expect(await repository.findById(WS, row.id, { createdAfter: T0 })).toBeUndefined();
      expect(
        await repository.findById(WS, row.id, { createdAfter: new Date(T0.getTime() - 1) }),
      ).toBeDefined();
    });

    it("keeps one decimal exactly", async () => {
      const row = newRow({ confidence: 12.3 });
      await repository.insert(WS, row);
      expect((await repository.findById(WS, row.id))?.confidence).toBe(12.3);
    });

    it("reads inside a transaction with a row lock", async () => {
      const row = newRow();
      await repository.insert(WS, row);
      const found = await runner.run((tx) => repository.findById(WS, row.id, { lock: true }, tx));
      expect(found?.id).toBe(row.id);
    });

    it("joins the agent run id read-only", async () => {
      const row = newRow();
      const runId = randomUUID();
      await repository.insert(WS, row);
      await runs.insert(WS, { id: runId, classificationId: row.id, steps: [], now: T0 });
      expect((await repository.findById(WS, row.id))?.agentRunId).toBe(runId);
    });
  });

  describe("updateDecision", () => {
    const NEXT = {
      status: "approved",
      finalCode: "8517130000",
      overridden: true,
      path: PATH,
    } as const;
    const SNAPSHOT = {
      status: "needs_review",
      finalCode: null,
      overridden: false,
      path: PATH,
    } as const;

    it("writes the new state and the snapshot, then clears the snapshot", async () => {
      const row = newRow();
      await repository.insert(WS, row);
      const later = new Date(T0.getTime() + 1000);

      expect(
        await repository.updateDecision(WS, row.id, { next: NEXT, snapshot: SNAPSHOT, now: later }),
      ).toBe(1);
      expect(await repository.findById(WS, row.id)).toMatchObject({
        status: "approved",
        finalCode: "8517130000",
        overridden: true,
        path: PATH,
        snapshot: SNAPSHOT,
        updatedAt: later,
        createdAt: T0,
      });

      await repository.updateDecision(WS, row.id, {
        next: { status: "needs_review", finalCode: null, overridden: false, path: null },
        snapshot: null,
        now: later,
      });
      expect(await repository.findById(WS, row.id)).toMatchObject({ snapshot: null, path: null });
    });

    it("changes nothing for another workspace's record", async () => {
      const row = newRow();
      await repository.insert(WS, row);
      expect(
        await repository.updateDecision(OTHER_WS, row.id, { next: NEXT, snapshot: null, now: T0 }),
      ).toBe(0);
      expect((await repository.findById(WS, row.id))?.status).toBe("needs_review");
    });
  });

  describe("audit entries", () => {
    it("lists oldest first, and entries with the same instant in the order they were written", async () => {
      const row = newRow();
      await repository.insert(WS, row);
      const entry = (detail: string, at: Date) => ({
        id: randomUUID(),
        classificationId: row.id,
        at,
        actor: "Mina Lee",
        action: "approved" as const,
        detail,
      });
      await repository.insertAuditEntry(WS, entry("third", new Date(T0.getTime() + 5)));
      await repository.insertAuditEntry(WS, entry("first", T0));
      await repository.insertAuditEntry(WS, entry("second a", new Date(T0.getTime() + 1)));
      await repository.insertAuditEntry(WS, entry("second b", new Date(T0.getTime() + 1)));

      const entries = await repository.listAuditEntries(WS, row.id);

      expect(entries.map((item) => item.detail)).toEqual([
        "first",
        "second a",
        "second b",
        "third",
      ]);
      expect(entries[0]).toMatchObject({ actor: "Mina Lee", action: "approved", at: T0 });
    });

    it("is scoped by workspace", async () => {
      const row = newRow();
      await repository.insert(WS, row);
      await repository.insertAuditEntry(WS, {
        id: randomUUID(),
        classificationId: row.id,
        at: T0,
        actor: "AI agent",
        action: "created",
        detail: "x",
      });
      expect(await repository.listAuditEntries(OTHER_WS, row.id)).toEqual([]);
    });

    it("refuses an entry that points at another workspace's classification (23503)", async () => {
      const row = newRow();
      await repository.insert(WS, row);
      const error = await errorOf(
        repository.insertAuditEntry(OTHER_WS, {
          id: randomUUID(),
          classificationId: row.id,
          at: T0,
          actor: "x",
          action: "created",
          detail: "x",
        }),
      );
      expect(readDatabaseErrorCode(error)).toBe("23503");
    });
  });

  describe("agent runs", () => {
    const STEPS = [
      { id: "extract", title: "Extract product attributes", detail: "d", state: "done" },
      { id: "rank", title: "Rank candidates", detail: "d", state: "done" },
    ] as const;

    it("round-trips a completed run and is scoped by workspace", async () => {
      const row = newRow();
      const runId = randomUUID();
      await repository.insert(WS, row);
      await runs.insert(WS, { id: runId, classificationId: row.id, steps: STEPS, now: T0 });

      expect(await runs.findById(WS, runId)).toEqual({
        id: runId,
        classificationId: row.id,
        steps: STEPS,
        question: null,
        error: null,
        createdAt: T0,
        updatedAt: T0,
      });
      expect(await runs.findById(OTHER_WS, runId)).toBeUndefined();
    });

    it("refuses a run that points at another workspace's classification (23503)", async () => {
      const row = newRow();
      await repository.insert(WS, row);
      const error = await errorOf(
        runs.insert(OTHER_WS, { id: randomUUID(), classificationId: row.id, steps: [], now: T0 }),
      );
      expect(readDatabaseErrorCode(error)).toBe("23503");
    });
  });

  describe("delete and cleanup", () => {
    it("deleteById removes the audit entries and the run with it, and only in its own workspace", async () => {
      const row = newRow();
      await repository.insert(WS, row);
      await repository.insertAuditEntry(WS, {
        id: randomUUID(),
        classificationId: row.id,
        at: T0,
        actor: "x",
        action: "created",
        detail: "x",
      });
      await runs.insert(WS, { id: randomUUID(), classificationId: row.id, steps: [], now: T0 });

      expect(await repository.deleteById(OTHER_WS, row.id)).toBe(0);
      expect(await count("classifications")).toBe(1);

      expect(await repository.deleteById(WS, row.id)).toBe(1);
      expect(await count("classifications")).toBe(0);
      expect(await count("classification_audit_entries")).toBe(0);
      expect(await count("agent_runs")).toBe(0);
      expect(await repository.deleteById(WS, row.id)).toBe(0);
    });

    it("deleteExpired removes created_at <= cutoff in this workspace only, up to the limit", async () => {
      const cutoff = new Date(T0.getTime() + 10 * DAY_MS);
      const old = [0, 1, 2].map((day) => newRow({ now: new Date(T0.getTime() + day * DAY_MS) }));
      const atCutoff = newRow({ now: cutoff });
      const fresh = newRow({ now: new Date(cutoff.getTime() + 1) });
      const otherOld = newRow({ now: T0 });
      for (const row of [...old, atCutoff, fresh]) {
        await repository.insert(WS, row);
      }
      await repository.insert(OTHER_WS, otherOld);

      expect(await repository.deleteExpired(WS, cutoff, 2)).toBe(2);
      // 3 old, one at the cutoff and one fresh in this workspace, plus the other
      // workspace's row: 6 rows, 2 removed.
      expect(await count("classifications")).toBe(4);

      expect(await repository.deleteExpired(WS, cutoff, 100)).toBe(2);
      const left = await database.pool.query<{ id: string }>("SELECT id FROM classifications");
      expect(left.rows.map((item) => item.id).sort()).toEqual([fresh.id, otherOld.id].sort());
    });

    it("deleteExpired skips a row that another transaction has locked", async () => {
      const locked = newRow({ now: T0 });
      const free = newRow({ now: T0 });
      await repository.insert(WS, locked);
      await repository.insert(WS, free);
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT 1 FROM classifications WHERE id = $1 FOR UPDATE", [locked.id]);

        expect(await repository.deleteExpired(WS, new Date(T0.getTime() + 1), 100)).toBe(1);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
      const left = await database.pool.query<{ id: string }>("SELECT id FROM classifications");
      expect(left.rows.map((item) => item.id)).toEqual([locked.id]);
    });
  });

  describe("table rules (CHECK 23514)", () => {
    async function insertRaw(columns: Record<string, unknown>): Promise<void> {
      const merged: Record<string, unknown> = {
        id: randomUUID(),
        workspace_id: WS,
        description: "d",
        jurisdiction: "US_HTS",
        created_by: "Mina",
        ...columns,
      };
      const keys = Object.keys(merged);
      await database.pool.query(
        `INSERT INTO classifications (${keys.join(", ")}) VALUES (${keys.map((_, index) => `$${index + 1}`).join(", ")})`,
        Object.values(merged),
      );
    }

    it("accepts the minimal valid row and the edges of the limits", async () => {
      await insertRaw({});
      await insertRaw({
        description: "a".repeat(1000),
        sku: "s".repeat(100),
        material: "m".repeat(200),
        intended_use: "u".repeat(200),
        origin: "o".repeat(200),
        suggested_code: "123456",
        final_code: "123456789012",
        confidence: "100.0",
      });
      expect(await count("classifications")).toBe(2);
    });

    it.each([
      ["an empty description", { description: "" }],
      ["a description of 1001 characters", { description: "a".repeat(1001) }],
      ["an empty sku", { sku: "" }],
      ["a sku of 101 characters", { sku: "s".repeat(101) }],
      ["a material of 201 characters", { material: "m".repeat(201) }],
      ["an intended use of 201 characters", { intended_use: "u".repeat(201) }],
      ["an origin of 201 characters", { origin: "o".repeat(201) }],
      ["an unknown destination", { jurisdiction: "XX_NONE" }],
      ["an unknown status", { status: "done" }],
      ["a dotted suggested code", { suggested_code: "8518.30" }],
      ["a suggested code of 5 digits", { suggested_code: "12345" }],
      ["a suggested code of 13 digits", { suggested_code: "1234567890123" }],
      ["a dotted final code", { final_code: "8518.30.0000" }],
      ["a confidence above 100", { confidence: "100.1" }],
      ["a negative confidence", { confidence: "-0.1" }],
      ["candidates that are not an array", { candidates: "{}" }],
      ["evidence that is not an array", { evidence: '"x"' }],
      ["a path that is not an array", { path: "{}" }],
      ["a snapshot status without the overridden flag", { prev_status: "approved" }],
      ["a snapshot flag without a status", { prev_overridden: false }],
      ["a snapshot final code without a status", { prev_final_code: "8518300000" }],
      ["a snapshot with an unknown status", { prev_status: "done", prev_overridden: false }],
      ["a model version without the sample flag", { model_version: "stub-1" }],
    ])("rejects %s", async (_name, columns) => {
      const error = await errorOf(insertRaw(columns));
      expect(readDatabaseErrorCode(error)).toBe("23514");
    });

    it("accepts a complete snapshot, with or without a final code and a path", async () => {
      await insertRaw({ prev_status: "needs_review", prev_overridden: false });
      await insertRaw({
        prev_status: "approved",
        prev_overridden: true,
        prev_final_code: "8518300000",
        prev_path: "[]",
      });
      expect(await count("classifications")).toBe(2);
    });

    it("rejects a row for an unknown workspace (23503) and a repeated id (23505)", async () => {
      expect(readDatabaseErrorCode(await errorOf(insertRaw({ workspace_id: randomUUID() })))).toBe(
        "23503",
      );
      const id = randomUUID();
      await insertRaw({ id });
      expect(readDatabaseErrorCode(await errorOf(insertRaw({ id })))).toBe("23505");
    });

    it("deletes classifications with the workspace", async () => {
      await insertRaw({});
      await database.pool.query("DELETE FROM workspaces WHERE id = $1", [WS]);
      expect(await count("classifications")).toBe(0);
    });

    it("rejects an audit action outside the eight codes and a run with steps that are not an array", async () => {
      const row = newRow();
      await repository.insert(WS, row);
      const badAction = await errorOf(
        database.pool.query(
          `INSERT INTO classification_audit_entries (workspace_id, classification_id, at, actor, action, detail)
           VALUES ($1, $2, now(), 'x', 'deleted', 'x')`,
          [WS, row.id],
        ),
      );
      const badSteps = await errorOf(
        database.pool.query(
          `INSERT INTO agent_runs (workspace_id, classification_id, steps) VALUES ($1, $2, '{}')`,
          [WS, row.id],
        ),
      );
      expect(readDatabaseErrorCode(badAction)).toBe("23514");
      expect(readDatabaseErrorCode(badSteps)).toBe("23514");
    });
  });
});
