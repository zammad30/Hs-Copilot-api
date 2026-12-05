import { Logger } from "@nestjs/common";
import { PlanLimitReachedError } from "../../common/errors/app-error.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import type { IdGenerator } from "../../common/ids/id-generator.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { Clock } from "../../common/time/clock.js";
import { openTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/database.tokens.js";
import type { TransactionRunner } from "../../database/transaction-runner.js";
import type { AgentRunsService } from "../agent-runs/agent-runs.service.js";
import { StubClassificationEngine } from "../agent-runs/stub-classification-engine.js";
import type { TariffRepository } from "../tariff/tariff.repository.js";
import { TariffService } from "../tariff/tariff.service.js";
import type { UsageService } from "../workspaces/usage.service.js";
import type { WorkspacesService } from "../workspaces/workspaces.service.js";
import type { ClassificationRepository } from "./classifications.repository.js";
import {
  CLEANUP_BATCH_SIZE,
  CLEANUP_INTERVAL_MS,
  ClassificationsService,
} from "./classifications.service.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const NOW = new Date("2026-03-01T12:00:00.000Z");
const DAY_MS = 24 * 3600 * 1000;
const USER = {
  userId: "9c8d7e6f-5a4b-4c3d-8e2f-1a0b9c8d7e6f",
  workspaceId: WORKSPACE_ID,
  name: "Mina Lee",
  role: "analyst",
} as unknown as AuthenticatedUser;
const INPUT = {
  description: "Wireless headphones",
  attributes: { material: "plastic" },
  jurisdiction: "US_HTS",
} as const;
const ID_A = "00000000-0000-4000-8000-00000000000a";

interface Setup {
  retentionDays?: number;
  now?: () => Date;
  consume?: () => Promise<void>;
  found?: unknown;
}

function harness(setup: Setup = {}) {
  const calls: string[] = [];
  const tx = openTransaction({} as Database);
  const repository = {
    insert: vi.fn(() => {
      calls.push("insert");
      return Promise.resolve();
    }),
    insertAuditEntry: vi.fn((_w: unknown, entry: { action: string }) => {
      calls.push(`audit ${entry.action}`);
      return Promise.resolve();
    }),
    findById: vi.fn().mockResolvedValue(setup.found),
    listAuditEntries: vi.fn().mockResolvedValue([]),
    deleteExpired: vi.fn().mockResolvedValue(0),
  };
  const agentRuns = {
    recordRun: vi.fn(() => {
      calls.push("run");
      return Promise.resolve();
    }),
  };
  const usage = {
    consumeClassifications: vi.fn(() => {
      calls.push("consume");
      return setup.consume?.() ?? Promise.resolve();
    }),
  };
  const workspaces = {
    getPlanLimits: vi
      .fn()
      .mockResolvedValue({ limits: { auditRetentionDays: setup.retentionDays ?? 30 } }),
  };
  let counter = 0;
  const ids = { newId: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}` };
  const run = vi.fn((work: (transaction: typeof tx) => Promise<unknown>) => work(tx));
  const clock = { now: setup.now ?? (() => NOW) } as unknown as Clock;
  // No imported tariff data: the sample behavior of Phase 5.
  const tariff = new TariffService({
    findCurrentEdition: vi.fn().mockResolvedValue(undefined),
  } as unknown as TariffRepository);
  const service = new ClassificationsService(
    repository as unknown as ClassificationRepository,
    { run } as unknown as TransactionRunner,
    clock,
    ids as unknown as IdGenerator,
    new StubClassificationEngine(tariff),
    agentRuns as unknown as AgentRunsService,
    tariff,
    usage as unknown as UsageService,
    workspaces as unknown as WorkspacesService,
  );
  return { service, repository, agentRuns, usage, workspaces, calls, run, tx };
}

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("ClassificationsService.create", () => {
  it("does everything in one transaction and counts the usage last", async () => {
    const h = harness();

    await h.service.create(USER, INPUT);

    expect(h.run).toHaveBeenCalledTimes(1);
    expect(h.calls).toEqual([
      "insert",
      "audit created",
      "audit research_completed",
      "run",
      "consume",
    ]);
    expect(h.usage.consumeClassifications).toHaveBeenCalledWith(WORKSPACE_ID, 1, NOW, h.tx);
    for (const fn of [h.repository.insert, h.repository.insertAuditEntry, h.agentRuns.recordRun]) {
      for (const call of fn.mock.calls) {
        expect(call.at(-1)).toBe(h.tx);
      }
    }
  });

  it("returns the two ids, the ones that were stored", async () => {
    const h = harness();
    const result = await h.service.create(USER, INPUT);
    const stored = h.repository.insert.mock.calls[0] as unknown as [unknown, { id: string }];
    const run = h.agentRuns.recordRun.mock.calls[0] as unknown as [unknown, { id: string }];
    expect(result).toEqual({ classificationId: stored[1].id, agentRunId: run[1].id });
    expect(result.classificationId).not.toBe(result.agentRunId);
  });

  it("stores the stub result as a finished record: needs_review, the path of the suggested code, sample model", async () => {
    const h = harness();
    await h.service.create(USER, INPUT);

    const row = (
      h.repository.insert.mock.calls[0] as unknown as [unknown, Record<string, unknown>]
    )[1];
    expect(row).toMatchObject({
      description: "Wireless headphones",
      material: "plastic",
      intendedUse: undefined,
      jurisdiction: "US_HTS",
      suggestedCode: "8518300000",
      confidence: 88.5,
      status: "needs_review",
      model: { version: "stub-1", isSample: true },
      createdBy: "Mina Lee",
      now: NOW,
    });
    const path = row["path"] as { level: string; code: string }[];
    expect(path.at(-1)).toMatchObject({ level: "national", code: "8518.30.0000" });
    expect(row["candidates"]).toHaveLength(3);
  });

  it("writes the two audit entries: created by the user, research_completed by the AI agent", async () => {
    const h = harness();
    await h.service.create(USER, INPUT);
    const entries = h.repository.insertAuditEntry.mock.calls.map(
      (call) => (call as unknown as [unknown, Record<string, unknown>])[1],
    );
    expect(entries.map((entry) => [entry["actor"], entry["action"]])).toEqual([
      ["Mina Lee", "created"],
      ["AI agent", "research_completed"],
    ]);
    expect(entries[1]?.["detail"]).toBe("Research completed. Top candidate 8518.30.0000 at 88.5%");
    expect(new Set(entries.map((entry) => entry["id"])).size).toBe(2);
  });

  it("records a completed run with all four steps done", async () => {
    const h = harness();
    await h.service.create(USER, INPUT);
    const run = (
      h.agentRuns.recordRun.mock.calls[0] as unknown as [unknown, { steps: { state: string }[] }]
    )[1];
    expect(run.steps.map((step) => step.state)).toEqual(["done", "done", "done", "done"]);
  });

  it("lets the refusal of the plan through, after the writes, which the transaction rolls back", async () => {
    const refusal = new PlanLimitReachedError("classifications", 5, 5);
    const h = harness({ consume: () => Promise.reject(refusal) });
    const error = await errorOf(h.service.create(USER, INPUT));
    expect(error).toBe(refusal);
    expect(h.calls.at(-1)).toBe("consume");
  });
});

describe("ClassificationsService.get", () => {
  it.each(["", "abc", "A1B2C3D4-0000-4000-8000-000000000001", "1234", "../etc/passwd"])(
    "answers 404 for the malformed id %j without any query",
    async (id) => {
      const h = harness();
      const error = await errorOf(h.service.get(USER, id));
      expect(error).toMatchObject({ status: 404, code: "not_found" });
      expect(h.workspaces.getPlanLimits).not.toHaveBeenCalled();
      expect(h.repository.findById).not.toHaveBeenCalled();
    },
  );

  it("looks the record up with the expiry cutoff of the plan retention", async () => {
    const h = harness({ retentionDays: 365 });
    await errorOf(h.service.get(USER, ID_A));
    expect(h.repository.findById).toHaveBeenCalledWith(WORKSPACE_ID, ID_A, {
      createdAfter: new Date(NOW.getTime() - 365 * DAY_MS),
    });
  });

  it("answers 404 when nothing is found: unknown, other workspace or expired", async () => {
    const h = harness({ found: undefined });
    expect(await errorOf(h.service.get(USER, ID_A))).toMatchObject({ status: 404 });
    expect(h.repository.listAuditEntries).not.toHaveBeenCalled();
  });
});

describe("ClassificationsService.cleanupExpiredIfDue", () => {
  it("deletes up to the batch size with the cutoff of the plan, and then waits a minute", async () => {
    let current = NOW;
    const h = harness({ now: () => current });

    await h.service.cleanupExpiredIfDue(WORKSPACE_ID);
    expect(h.repository.deleteExpired).toHaveBeenCalledWith(
      WORKSPACE_ID,
      new Date(NOW.getTime() - 30 * DAY_MS),
      CLEANUP_BATCH_SIZE,
    );
    expect(CLEANUP_BATCH_SIZE).toBe(100);

    current = new Date(NOW.getTime() + CLEANUP_INTERVAL_MS - 1);
    await h.service.cleanupExpiredIfDue(WORKSPACE_ID);
    expect(h.repository.deleteExpired).toHaveBeenCalledTimes(1);

    current = new Date(NOW.getTime() + CLEANUP_INTERVAL_MS);
    await h.service.cleanupExpiredIfDue(WORKSPACE_ID);
    expect(h.repository.deleteExpired).toHaveBeenCalledTimes(2);
  });

  it("logs a failure by code only and does not throw, and does not retry at once", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const h = harness();
    h.repository.deleteExpired.mockRejectedValue(
      Object.assign(new Error("select secret_column from classifications where x = 'a@b.c'"), {
        code: "57P01",
      }),
    );

    await expect(h.service.cleanupExpiredIfDue(WORKSPACE_ID)).resolves.toBeUndefined();
    await h.service.cleanupExpiredIfDue(WORKSPACE_ID);

    expect(h.repository.deleteExpired).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("57P01");
    expect(logged).not.toContain("secret_column");
    expect(logged).not.toContain("a@b.c");
    warn.mockRestore();
  });
});
